import type { CronPreset } from "@ella/core";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SettingsGroup, SettingsRow } from "../components/settings/SettingsRows";
import { RoutineSchedule } from "./routines/RoutineSchedule";
import { MessageTriggerCard } from "./routines/routine-editor/trigger-cards";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("../lib/routines/cron", () => ({
  cronFreqLabel: (value: string) => value,
  cronUnitLabel: (value: string) => value,
}));

function expectCard(markup: string) {
  expect(markup.match(/data-slot="card"/g)).toHaveLength(1);
  expect(markup).toContain("group/card"); // The shared card owns its motion adapter.
}

it("frames a settings group with the shared BEUI card", () => {
  const markup = renderToStaticMarkup(
    <SettingsGroup title="Connection">
      <SettingsRow label="Enabled" control={<button type="button">On</button>} />
    </SettingsGroup>,
  );
  expectCard(markup);
  expect(markup).toContain("Connection");
  expect(markup).toContain('<button type="button">On</button>');
});

it("frames a routine message trigger with the shared BEUI card", () => {
  const markup = renderToStaticMarkup(
    <MessageTriggerCard provider="fixture" onRemove={() => {}} />,
  );
  expectCard(markup);
  expect(markup).toContain("Message event");
  expect(markup).toContain("Remove message trigger");
});

it("frames a routine schedule with the shared BEUI card", () => {
  const markup = renderToStaticMarkup(
    <RoutineSchedule
      value={{ freq: "Every day", time: "9:00 AM", n: 1, unit: "hours", cron: "" } as CronPreset}
      onChange={() => {}}
      onRemove={() => {}}
    />,
  );
  expectCard(markup);
  expect(markup).toContain("On a schedule");
  expect(markup).toContain("Remove schedule");
});
