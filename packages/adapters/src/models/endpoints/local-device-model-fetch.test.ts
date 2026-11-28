import { describe, expect, it, vi } from "vitest";
import { createLocalDeviceModelFetch } from "./local-device-model-fetch.js";

const localDevice = { deviceId: "device-id", endpointId: "4d021c51-58b4-478b-8d35-68f78d298a32" };
const baseUrl = "http://127.0.0.1:11434/v1";

describe("local device model transport", () => {
  it("forwards only to the selected account and device, preserving streamed UTF-8 bytes", async () => {
    const data = Buffer.from('data: {"text":"你好"}\n\n');
    const request = vi.fn(async function* () {
      yield { status: 200, contentType: "text/event-stream" };
      yield { chunk: data.subarray(0, 16).toString("base64") };
      yield { chunk: data.subarray(16).toString("base64") };
    });
    const transport = createLocalDeviceModelFetch({ request }, "owner", localDevice, baseUrl);
    const body = JSON.stringify({ model: "fixture", stream: true });
    const response = await transport(`${baseUrl}/chat/completions`, { method: "POST", body });

    expect(request).toHaveBeenCalledExactlyOnceWith(
      "owner",
      {
        method: "localModelRequest",
        botId: "model",
        endpointId: localDevice.endpointId,
        operation: "chat",
        body,
      },
      expect.any(AbortSignal),
      "device-id",
    );
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe(data.toString("utf8"));
  });

  it("refuses a differently addressed request or unsupported operation before reaching a device", async () => {
    const request = vi.fn();
    const transport = createLocalDeviceModelFetch({ request }, "owner", localDevice, baseUrl);
    await expect(transport("http://127.0.0.1:1234/v1/models")).rejects.toThrow();
    await expect(transport(`${baseUrl}/health`)).rejects.toThrow();
    await expect(transport(`${baseUrl}/models?redirect=1`)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("cancels the paired device request when the consumer stops reading", async () => {
    const cancel = vi.fn();
    const request = vi.fn(async function* () {
      try {
        yield { status: 200, contentType: "application/json" };
        yield { chunk: "e30=" };
      } finally {
        cancel();
      }
    });
    const transport = createLocalDeviceModelFetch({ request }, "owner", localDevice, baseUrl);
    const response = await transport(`${baseUrl}/models`);
    await response.body?.cancel();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
