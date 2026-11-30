import { BUILTIN_TOOL_NAMES } from "@ella/contracts";
import { FieldError, FieldGroup, Input, SwitchField } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import type { BuilderPanelProps } from "./builder-panel";

function humanizeTool(name: string): string {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every built-in tool, switched on or off; search narrows the list while it is long. */
export function ToolsPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const { t } = useLingui();
  const [filter, setFilter] = useState("");
  const enabled = useMemo(
    () => new Map(config.capabilities.builtinTools.map((tool) => [tool.id, tool.enabled])),
    [config.capabilities.builtinTools],
  );
  const names = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return query
      ? BUILTIN_TOOL_NAMES.filter((name) => humanizeTool(name).toLowerCase().includes(query))
      : BUILTIN_TOOL_NAMES;
  }, [filter]);
  return (
    <FieldGroup>
      <Input
        type="search"
        value={filter}
        placeholder={t`Search tools`}
        aria-label={t`Search tools`}
        disabled={disabled}
        onChange={(event) => setFilter(event.target.value)}
      />
      {names.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>No tools match.</Trans>
        </p>
      ) : null}
      {names.map((name) => (
        <SwitchField
          key={name}
          label={humanizeTool(name)}
          checked={enabled.get(name) ?? true}
          disabled={disabled}
          onCheckedChange={(checked) =>
            update((current) => {
              const tools = current.capabilities.builtinTools;
              const index = tools.findIndex((tool) => tool.id === name);
              return {
                ...current,
                capabilities: {
                  ...current.capabilities,
                  builtinTools:
                    index === -1
                      ? [...tools, { id: name, enabled: checked }]
                      : tools.map((tool, at) =>
                          at === index ? { ...tool, enabled: checked } : tool,
                        ),
                },
              };
            })
          }
        />
      ))}
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}
