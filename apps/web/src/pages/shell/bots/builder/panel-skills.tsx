import { FieldError, FieldGroup, SwitchField } from "@ella/ui-web";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { BuilderPanelProps } from "./builder-panel";

/**
 * Reusable how-to skills, from the space's agent skill catalog only. Taught skills are recordings
 * of past work, not publishable configuration, so they never appear here.
 */
export function SkillsPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const queries = useSpaceQueries();
  const skills = useQuery(queries.agentSkills.list.queryOptions()).data ?? [];
  const attached = new Map(config.capabilities.skills.map((skill) => [skill.skillId, skill]));
  return (
    <FieldGroup>
      {skills.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>No skills are available in this space.</Trans>
        </p>
      ) : null}
      {skills.map((skill) => {
        const entry = attached.get(skill.id);
        return (
          <SwitchField
            key={skill.id}
            label={skill.name}
            description={skill.description}
            checked={Boolean(entry)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              update((current) => ({
                ...current,
                capabilities: {
                  ...current.capabilities,
                  skills: checked
                    ? [...current.capabilities.skills, { skillId: skill.id, required: true }]
                    : current.capabilities.skills.filter((entry) => entry.skillId !== skill.id),
                },
              }))
            }
          />
        );
      })}
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}
