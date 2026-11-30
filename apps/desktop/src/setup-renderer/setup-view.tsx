import { Button } from "@ella/ui-web/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ella/ui-web/components/ui/collapsible";
import { Field, FieldLabel } from "@ella/ui-web/components/ui/field";
import { Input } from "@ella/ui-web/components/ui/input";
import { Progress } from "@ella/ui-web/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@ella/ui-web/components/ui/radio-group";
import { Textarea } from "@ella/ui-web/components/ui/textarea";
import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

interface StackViewState {
  progress: number;
  detailsOpen: boolean;
  hasOutput: boolean;
  output: string[];
}

const INITIAL_STACK: StackViewState = {
  progress: 0,
  detailsOpen: false,
  hasOutput: false,
  output: [],
};

function Choice({ id, title, description }: { id: string; title: string; description: string }) {
  const value = id.slice("mode-".length);
  return (
    <label className="choice" htmlFor={id}>
      <RadioGroupItem id={id} value={value} className="mt-0.5" />
      <span className="choice-text">
        <span className="choice-title">{title}</span>
        <span className="choice-description">{description}</span>
      </span>
    </label>
  );
}

function StackView({
  state,
  onToggle,
}: {
  state: StackViewState;
  onToggle: (open: boolean) => void;
}) {
  useLayoutEffect(() => {
    if (!state.detailsOpen) return;
    const output = document.getElementById("stack-output");
    if (output !== null) output.scrollTop = output.scrollHeight;
  }, [state.detailsOpen, state.output]);

  return (
    <div id="stack" hidden>
      <Collapsible open={state.detailsOpen} onOpenChange={onToggle}>
        <div className="stack-head">
          <p id="stack-phase" className="stack-phase" role="status" aria-live="polite" />
          <CollapsibleTrigger
            render={
              <Button
                id="stack-details"
                variant="text"
                size="icon-sm"
                type="button"
                aria-label="Technical details"
                title="Technical details"
              />
            }
          >
            <svg
              className="fill-none stroke-current"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              viewBox="0 0 16 16"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M3.5 4.5 7 8l-3.5 3.5M8.5 11.5H13" />
            </svg>
          </CollapsibleTrigger>
        </div>
        <Progress
          id="stack-progress"
          className="stack-progress"
          value={state.progress}
          aria-label="Setup progress"
          hidden
        />
        <p id="stack-detail" className="stack-detail" />
        <CollapsibleContent id="stack-output" className="stack-output" keepMounted>
          {state.output.join("\n")}
        </CollapsibleContent>
      </Collapsible>
      <p id="stack-hint" className="stack-hint" hidden />
    </div>
  );
}

function SetupPage() {
  const [stack, setStack] = useState(INITIAL_STACK);

  useEffect(() => {
    const progress = (event: Event) => {
      const value = (event as CustomEvent<number>).detail;
      setStack((current) => ({ ...current, progress: value }));
    };
    const details = (event: Event) => {
      const value = (event as CustomEvent<StackViewState>).detail;
      setStack(value);
    };
    window.addEventListener("setup:progress", progress);
    window.addEventListener("setup:details", details);
    return () => {
      window.removeEventListener("setup:progress", progress);
      window.removeEventListener("setup:details", details);
    };
  }, []);

  return (
    <>
      <header className="titlebar">
        <span className="titlebar-name">Ella</span>
        <Button
          id="quit"
          className="titlebar-quit"
          variant="text"
          size="xs"
          type="button"
          title="Quit Ella"
        >
          Quit
        </Button>
      </header>

      <main className="shell">
        <h1 className="heading">Welcome to Ella</h1>
        <p className="subheading">Choose where Ella runs.</p>

        <form id="setup" noValidate>
          <RadioGroup name="mode" defaultValue="cloud" className="choices" aria-label="Instance">
            <Choice id="mode-cloud" title="Ella Cloud" description="Nothing to install." />
            <Choice
              id="mode-new"
              title="This computer"
              description="Your data stays on this computer."
            />
            <Choice
              id="mode-existing"
              title="Existing instance"
              description="Connect to a server you or your team already run."
            />
          </RadioGroup>

          <section id="panel-new" className="panel">
            <StackView
              state={stack}
              onToggle={(open) =>
                window.dispatchEvent(new CustomEvent("setup:toggle-details", { detail: open }))
              }
            />
          </section>

          <section id="panel-existing" className="panel" hidden>
            <Field>
              <FieldLabel htmlFor="server-url">Server address</FieldLabel>
              <Input
                id="server-url"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="https://ella.example.com"
                className="font-mono text-body-sm"
              />
            </Field>
            <Collapsible id="server-headers-section" className="headers">
              <CollapsibleTrigger render={<Button variant="text" size="sm" type="button" />}>
                Headers
              </CollapsibleTrigger>
              <CollapsibleContent className="headers-panel" keepMounted>
                <Textarea
                  id="server-headers"
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="Headers"
                  placeholder="Name: value"
                  className="font-mono text-body-sm"
                />
              </CollapsibleContent>
            </Collapsible>
          </section>

          <p id="status" className="status" role="status" aria-live="polite" />

          <div className="actions">
            <Button id="check" variant="secondary" type="button">
              Check connection
            </Button>
            <Button id="continue" type="submit">
              Continue
            </Button>
          </div>
        </form>
      </main>
    </>
  );
}

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`setup view is missing #${id}`);
  return node as T;
}

/** Render once, then let the existing controller own the form's imperative IPC state. */
export function mountSetupView(): () => void {
  const root = createRoot(element("root"));
  flushSync(() => root.render(<SetupPage />));
  return () => root.unmount();
}
