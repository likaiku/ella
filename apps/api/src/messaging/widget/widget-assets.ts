/**
 * The page-side script a site pastes in. It carries no connection id of its own: the snippet's
 * `data-connection` names the bot, and the script reads it from its own tag so one file serves every
 * site and stays cacheable. It keeps the visitor's token for this tab only, so a reload continues
 * the same conversation, and every call it makes is a cross-origin request whose real `Origin` the
 * server checks against the connection's allowlist.
 */
export const WIDGET_EMBED_SCRIPT = `(function () {
  "use strict";
  if (window.__ellaWidget) return;
  window.__ellaWidget = true;
  var script = document.currentScript || document.querySelector("script[data-connection][src]");
  if (!script) return;
  var connection = (script.getAttribute("data-connection") || "").trim();
  if (!connection) return;
  var base = script.src.replace(/\\/embed\\.js(?:[?#].*)?$/, "");
  if (!base || base === script.src) return;
  var frameOrigin = new URL(base).origin;
  var frameUrl = base + "/" + encodeURIComponent(connection) + "/frame";
  var storageKey = "ella-widget-session:" + connection;
  var token = null;
  var starting = null;
  var cursor = 0;
  var open = false;
  var iframe = null;
  var stream = null;

  try {
    token = window.sessionStorage.getItem(storageKey);
  } catch (error) {
    token = null;
  }

  var host = document.createElement("div");
  host.style.cssText =
    "position:fixed;right:20px;bottom:20px;z-index:2147483000;font:inherit;";
  var button = document.createElement("button");
  button.type = "button";
  button.textContent = "Chat";
  button.setAttribute("aria-expanded", "false");
  button.style.cssText =
    "height:48px;padding:0 20px;border:0;border-radius:24px;background:#111;color:#fff;font:600 15px system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.18);";
  host.appendChild(button);
  (document.body || document.documentElement).appendChild(host);

  function post(payload) {
    if (iframe && iframe.contentWindow) iframe.contentWindow.postMessage(payload, frameOrigin);
  }

  function show(next) {
    open = next;
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Close" : "Chat";
    if (!iframe) return;
    iframe.style.display = open ? "block" : "none";
  }

  function openFrame() {
    if (!iframe) {
      iframe = document.createElement("iframe");
      iframe.title = "Chat";
      iframe.src = frameUrl;
      iframe.setAttribute("allow", "");
      iframe.style.cssText =
        "position:fixed;right:20px;bottom:80px;width:360px;height:min(560px,calc(100vh - 120px));border:0;border-radius:16px;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.22);z-index:2147483000;";
      document.body.appendChild(iframe);
    }
    show(true);
  }

  function remember(next) {
    token = next;
    try {
      if (next) window.sessionStorage.setItem(storageKey, next);
      else window.sessionStorage.removeItem(storageKey);
    } catch (error) {
      // Storage can be off; this tab still keeps the token in memory.
    }
  }

  function restart() {
    // The server no longer knows this session, so forget it and open a new conversation.
    remember(null);
    starting = null;
    if (stream) {
      stream.abort();
      stream = null;
    }
  }

  function session() {
    if (starting) return starting;
    var headers = { "content-type": "application/json" };
    // A token from this tab continues its conversation; the server replaces an expired one.
    if (token) headers.authorization = "Bearer " + token;
    starting = fetch(base + "/" + encodeURIComponent(connection) + "/session", {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: headers,
      body: "{}"
    }).then(function (response) {
      if (!response.ok) throw new Error("unavailable");
      return response.json();
    }).then(function (grant) {
      remember(grant.token);
      post({ type: "greeting", name: grant.botName });
      listen();
      return grant;
    }).catch(function (error) {
      starting = null;
      throw error;
    });
    return starting;
  }

  function send(text) {
    function attempt(again) {
      return session().then(function () {
        var nonce = "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        return fetch(base + "/" + encodeURIComponent(connection) + "/messages", {
          method: "POST",
          mode: "cors",
          credentials: "omit",
          headers: {
            "authorization": "Bearer " + token,
            "content-type": "application/json"
          },
          body: JSON.stringify({ clientNonce: nonce, content: text })
        });
      }).then(function (response) {
        if (response.status === 401 && !again) {
          restart();
          return attempt(true);
        }
        if (!response.ok) throw new Error("unavailable");
      }).catch(function () {
        post({ type: "error" });
      });
    }
    attempt(false);
  }

  function rate(answers) {
    fetch(base + "/" + encodeURIComponent(connection) + "/satisfaction", {
      method: "POST", mode: "cors", credentials: "omit",
      headers: { "authorization": "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(answers)
    }).then(function (response) {
      if (!response.ok) throw new Error("unavailable");
      post({ type: "ratingSaved" });
    }).catch(function () {
      post({ type: "ratingFailed" });
    });
  }

  /** One held read; when it ends the page reopens it, and reopening is the catch-up. */
  function listen() {
    if (stream || !token) return;
    var controller = new AbortController();
    stream = controller;
    fetch(
      base + "/" + encodeURIComponent(connection) + "/messages/stream?after=" + cursor,
      {
        mode: "cors",
        credentials: "omit",
        headers: { "authorization": "Bearer " + token, "accept": "text/event-stream" },
        signal: controller.signal
      }
    ).then(function (response) {
      if (response.status === 401) {
        restart();
        throw new Error("expired");
      }
      if (!response.ok || !response.body) throw new Error("unavailable");
      var reader = response.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) throw new Error("closed");
          buffer += decoder.decode(chunk.value, { stream: true });
          var frames = buffer.split("\\n\\n");
          buffer = frames.pop();
          frames.forEach(read);
          return pump();
        });
      }
      return pump();
    }).catch(function () {
      if (stream === controller) stream = null;
      if (!open) return;
      // A dropped stream reopens; a forgotten session is renewed first.
      setTimeout(function () {
        if (token) listen();
        else
          session().then(listen).catch(function () {
            post({ type: "error" });
          });
      }, 3000);
    });
  }

  function read(frame) {
    var event = "";
    var data = "";
    frame.split("\\n").forEach(function (line) {
      if (line.indexOf("event:") === 0) event = line.slice(6).trim();
      else if (line.indexOf("data:") === 0) data += line.slice(5).trim();
    });
    if (event !== "replies" || !data) return;
    var page;
    try {
      page = JSON.parse(data);
    } catch (error) {
      return;
    }
    cursor = page.cursor;
    post({ type: "replies", replies: page.replies });
  }

  button.addEventListener("click", function () {
    if (open) {
      show(false);
      return;
    }
    openFrame();
    session().then(listen).catch(function () {
      post({ type: "error" });
    });
  });

  window.addEventListener("message", function (event) {
    if (event.origin !== frameOrigin) return;
    if (!iframe || event.source !== iframe.contentWindow) return;
    var message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "send" && typeof message.text === "string") send(message.text);
    else if (message.type === "rate" && token) rate(message.answers);
    else if (message.type === "close") show(false);
    else if (message.type === "ready") {
      var greeting = { type: "greeting" };
      post(greeting);
    }
  });
})();
`;

/**
 * The frame renders and nothing else: it never holds the visitor's token and never calls the API.
 * The page around it owns both, which keeps every request carrying the reader's real origin.
 */
export const WIDGET_FRAME_SCRIPT = `(function () {
  "use strict";
  var ancestors = location.ancestorOrigins;
  var parentOrigin = (ancestors && ancestors[0]) || null;
  if (!parentOrigin) {
    try {
      parentOrigin = document.referrer ? new URL(document.referrer).origin : null;
    } catch (error) {
      parentOrigin = null;
    }
  }
  var target = parentOrigin || "*";
  var list = document.getElementById("messages");
  var form = document.getElementById("composer");
  var input = document.getElementById("text");
  var name = document.getElementById("name");
  var seen = 0;
  var ratingPanel = document.getElementById("rating-panel");
  var ratingForm = document.getElementById("rating-form");
  var ratingStatus = document.getElementById("rating-status");
  var ratingButton = document.getElementById("submit-rating");
  var rated = false;

  function send(payload) {
    if (parent) parent.postMessage(payload, target);
  }

  function bubble(reply) {
    var row = document.createElement("li");
    row.className = reply.role === "bot" ? "reply" : "mine";
    row.textContent = reply.text;
    list.appendChild(row);
    if (reply.role === "bot" && !rated) ratingPanel.hidden = false;
    list.scrollTop = list.scrollHeight;
  }

  function notice(text) {
    var row = document.createElement("li");
    row.className = "notice";
    row.textContent = text;
    list.appendChild(row);
  }

  ratingForm.addEventListener("submit", function (event) {
    event.preventDefault();
    if (ratingButton.disabled) return;
    var data = new FormData(ratingForm);
    ratingButton.disabled = true;
    ratingStatus.textContent = "";
    send({ type: "rate", answers: {
      rating: Number(data.get("rating")),
      solved: data.get("solved") === "yes",
      feedback: String(data.get("feedback") || "")
    }});
  });

  if (form && input) {
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text) return;
      input.value = "";
      send({ type: "send", text: text });
    });
    document.getElementById("close").addEventListener("click", function () {
      send({ type: "close" });
    });
  }

  window.addEventListener("message", function (event) {
    if (parentOrigin && event.origin !== parentOrigin) return;
    var message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "greeting") {
      if (typeof message.name === "string" && message.name) name.textContent = message.name;
    } else if (message.type === "replies" && Array.isArray(message.replies)) {
      message.replies.forEach(function (reply) {
        if (typeof reply.seq !== "number" || reply.seq <= seen) return;
        seen = reply.seq;
        bubble(reply);
      });
    } else if (message.type === "ratingSaved") {
      rated = true;
      ratingPanel.hidden = true;
      ratingStatus.textContent = "Rating submitted.";
      input.focus();
    } else if (message.type === "ratingFailed") {
      ratingButton.disabled = false;
      ratingStatus.textContent = "Couldn’t submit your rating. Try again.";
    } else if (message.type === "error") {
      notice("Chat is unavailable right now.");
    }
  });

  send({ type: "ready" });
})();
`;

export const WIDGET_FRAME_STYLE = `:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: flex; flex-direction: column;
  font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  background: #fff; color: #111;
}
header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 16px; border-bottom: 1px solid #e6e6e6;
}
header strong { font-size: 15px; font-weight: 600; }
#close {
  border: 0; background: none; color: #666; font-size: 20px; line-height: 1;
  cursor: pointer; padding: 4px 6px;
}
#messages {
  flex: 1; overflow-y: auto; margin: 0; padding: 16px;
  list-style: none; display: flex; flex-direction: column; gap: 10px;
}
#messages li { max-width: 85%; padding: 9px 12px; border-radius: 14px; white-space: pre-wrap; }
#messages .reply { background: #f2f2f2; align-self: flex-start; }
#messages .mine { background: #111; color: #fff; align-self: flex-end; }
#messages .notice { background: none; color: #666; font-size: 13px; align-self: center; }
#rating-panel, #rating-status { padding: 4px 16px; font-size: 14px; }
#rating-status:empty { display: none; }
#rating-panel { max-height: 65%; overflow-y: auto; }
#rating-panel summary { cursor: pointer; padding-block: 5px; }
#rating-form { display: grid; gap: 8px; margin: 8px 0; }
#rating-form fieldset { margin: 0; border: 0; padding: 0; }
#rating-form fieldset label { display: inline-flex; align-items: center; padding: 4px; cursor: pointer; }
#rating-form textarea { display: block; width: 100%; padding: 6px 8px; border: 1px solid #aaa; border-radius: 8px; font: inherit; color: inherit; background: transparent; }
#submit-rating { justify-self: start; border: 1px solid #aaa; padding: 6px 10px; border-radius: 8px; font: inherit; color: inherit; background: transparent; cursor: pointer; }
#composer { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid #e6e6e6; }
#text {
  flex: 1; resize: none; min-height: 40px; max-height: 120px;
  padding: 10px 12px; border: 1px solid #d8d8d8; border-radius: 12px;
  font: inherit; color: inherit; background: transparent;
}
#composer button {
  border: 0; border-radius: 12px; padding: 0 16px;
  background: #111; color: #fff; font: 600 14px inherit; cursor: pointer;
}
@media (prefers-color-scheme: dark) {
  body { background: #111; color: #f5f5f5; }
  header, #composer { border-color: #2a2a2a; }
  #messages .reply { background: #222; }
  #messages .mine { background: #f5f5f5; color: #111; }
  #text { border-color: #333; }
  #composer button { background: #f5f5f5; color: #111; }
}
`;

/** The frame's document: a header, a transcript and a composer, and nothing else. */
export function widgetFrameHtml(basePath: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chat</title>
<link rel="stylesheet" href="${basePath}/frame.css">
</head>
<body>
<header>
<strong id="name">Chat</strong>
<button id="close" type="button" aria-label="Close chat">&times;</button>
</header>
<ol id="messages"></ol>
<details id="rating-panel" hidden>
<summary>Rate this chat</summary>
<form id="rating-form">
<fieldset><legend>How many stars?</legend>
${[1, 2, 3, 4, 5].map((score) => `<label><input type="radio" name="rating" value="${score}" required>${score}</label>`).join("")}
</fieldset>
<fieldset><legend>Was your issue resolved?</legend>
<label><input name="solved" type="radio" value="yes" required>Yes</label>
<label><input name="solved" type="radio" value="no" required>No</label>
</fieldset>
<label>Feedback (optional)<textarea rows="2" maxlength="2000" name="feedback"></textarea></label>
<button id="submit-rating" type="submit">Submit rating</button>
</form>
</details>
<div id="rating-status" role="status"></div>
<form id="composer">
<textarea id="text" rows="1" aria-label="Message" placeholder="Message"></textarea>
<button type="submit">Send</button>
</form>
<script src="${basePath}/frame.js"></script>
</body>
</html>`;
}
