import type {
  Bot,
  BusinessRiskLevel,
  WorkflowDefinitionIssue,
  WorkflowDefinitionV1,
  WorkflowNode,
  WorkflowNodeType,
} from "@ella/contracts";
import { BusinessRiskLevelSchema } from "@ella/contracts";
import {
  Button,
  Disclosure,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Textarea,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import type { WorkflowFlowEdge, WorkflowFlowNode } from "./workflow-canvas-model";
import { WORKFLOW_BUILDER_NODE_TYPES } from "./workflow-canvas-model";
import { workflowNodeTypeLabel, workflowRiskLabel } from "./workflow-labels";

export type EdgePatch = { when?: string; joinPolicy?: "all_success" | "any_success" };

export type WorkflowInspectorProps = {
  definition: WorkflowDefinitionV1;
  name: string;
  onNameChange: (name: string) => void;
  readOnly: boolean;
  selectedNode: WorkflowFlowNode | undefined;
  selectedEdge: WorkflowFlowEdge | undefined;
  issues: readonly WorkflowDefinitionIssue[];
  bots: readonly Bot[];
  onUpdateNode: (nodeKey: string, patch: (node: WorkflowNode) => WorkflowNode) => void;
  onDeleteNode: (nodeKey: string) => void;
  onUpdateEdge: (edgeId: string, patch: EdgePatch) => void;
  onDeleteEdge: (edgeId: string) => void;
  onFocusIssue: (path: readonly (string | number)[]) => void;
};

function JsonField({
  label,
  value,
  readOnly,
  onChange,
}: {
  label: ReactNode;
  value: unknown;
  readOnly: boolean;
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  const [text, setText] = useState(() =>
    value === undefined ? "" : JSON.stringify(value, null, 2),
  );
  const [invalid, setInvalid] = useState(false);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        value={text}
        disabled={readOnly}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (next.trim() === "") {
            setInvalid(false);
            onChange(undefined);
            return;
          }
          try {
            onChange(JSON.parse(next));
            setInvalid(false);
          } catch {
            setInvalid(true);
          }
        }}
      />
      {invalid ? (
        <p role="alert" className="text-body-sm text-destructive">
          <Trans>Invalid JSON</Trans>
        </p>
      ) : null}
    </Field>
  );
}

function NodeFields({
  node,
  bots,
  readOnly,
  ioVersion,
  onUpdate,
}: {
  node: WorkflowNode;
  bots: readonly Bot[];
  readOnly: boolean;
  ioVersion: 1 | 2 | undefined;
  onUpdate: (patch: (node: WorkflowNode) => WorkflowNode) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const config = node.config;
  const setConfig = (patch: Record<string, unknown>) =>
    onUpdate((current) => ({ ...current, config: { ...current.config, ...patch } }));
  const botOptions = bots.map((bot) => ({ value: bot.id, label: bot.name }));
  const timeoutSeconds =
    typeof node.timeoutMs === "number" ? Math.round(node.timeoutMs / 1_000) : "";

  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={`${id}-type`}>
          <Trans>Type</Trans>
        </FieldLabel>
        <OptionSelect<WorkflowNodeType>
          id={`${id}-type`}
          value={node.type}
          disabled={readOnly}
          onValueChange={(type) => onUpdate((current) => ({ ...current, type }))}
          options={WORKFLOW_BUILDER_NODE_TYPES.map((type) => ({
            value: type,
            label: workflowNodeTypeLabel(type),
          }))}
        />
      </Field>
      {node.type === "agent" || node.type === "tool" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-bot`}>
            <Trans>Agent</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${id}-bot`}
            value={typeof config.botId === "string" ? config.botId : null}
            disabled={readOnly}
            onValueChange={(botId) => setConfig({ botId })}
            options={botOptions}
          />
        </Field>
      ) : null}
      {node.type === "tool" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-tool`}>
            <Trans>Tool</Trans>
          </FieldLabel>
          <Input
            id={`${id}-tool`}
            value={typeof config.toolName === "string" ? config.toolName : ""}
            disabled={readOnly}
            onChange={(event) => setConfig({ toolName: event.target.value })}
          />
        </Field>
      ) : null}
      {node.type === "condition" ? (
        <JsonField
          label={<Trans>Condition</Trans>}
          value={config.when}
          readOnly={readOnly}
          onChange={(when) => setConfig({ when })}
        />
      ) : null}
      {node.type === "transform" ? (
        <JsonField
          label={<Trans>Set</Trans>}
          value={config.set}
          readOnly={readOnly}
          onChange={(set) => setConfig({ set })}
        />
      ) : null}
      {node.type === "delay" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-delay`}>
            <Trans>Delay (ms)</Trans>
          </FieldLabel>
          <Input
            id={`${id}-delay`}
            type="number"
            min={0}
            value={typeof config.delayMs === "number" ? config.delayMs : 0}
            disabled={readOnly}
            onChange={(event) => setConfig({ delayMs: Math.max(0, Number(event.target.value)) })}
          />
        </Field>
      ) : null}
      {node.type === "approval" ? (
        <>
          <Field>
            <FieldLabel htmlFor={`${id}-risk`}>
              <Trans>Risk</Trans>
            </FieldLabel>
            <OptionSelect<BusinessRiskLevel>
              id={`${id}-risk`}
              value={
                typeof config.riskLevel === "string"
                  ? (config.riskLevel as BusinessRiskLevel)
                  : "HIGH_RISK_WRITE"
              }
              disabled={readOnly}
              onValueChange={(riskLevel) => setConfig({ riskLevel })}
              options={BusinessRiskLevelSchema.options.map((level) => ({
                value: level,
                label: workflowRiskLabel(level),
              }))}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-summary`}>
              <Trans>Summary</Trans>
            </FieldLabel>
            <Textarea
              id={`${id}-summary`}
              value={typeof config.prompt === "string" ? config.prompt : ""}
              disabled={readOnly}
              onChange={(event) => setConfig({ prompt: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-expires`}>
              <Trans>Expires after (minutes)</Trans>
            </FieldLabel>
            <Input
              id={`${id}-expires`}
              type="number"
              min={0}
              value={typeof config.expiresInMs === "number" ? config.expiresInMs / 60_000 : ""}
              disabled={readOnly}
              onChange={(event) => {
                const minutes = event.target.value;
                setConfig({
                  expiresInMs: minutes === "" ? undefined : Math.max(0, Number(minutes)) * 60_000,
                });
              }}
            />
          </Field>
        </>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${id}-timeout`}>
          <Trans>Timeout (seconds)</Trans>
        </FieldLabel>
        <Input
          id={`${id}-timeout`}
          type="number"
          min={0}
          value={timeoutSeconds}
          disabled={readOnly}
          onChange={(event) => {
            const seconds = event.target.value;
            onUpdate((current) => ({
              ...current,
              ...(seconds === ""
                ? { timeoutMs: undefined }
                : { timeoutMs: Number(seconds) * 1_000 }),
            }));
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-retries`}>
          <Trans>Retries</Trans>
        </FieldLabel>
        <Input
          id={`${id}-retries`}
          type="number"
          min={0}
          max={20}
          value={node.retry?.maxRetries ?? 0}
          disabled={readOnly}
          onChange={(event) =>
            onUpdate((current) => ({
              ...current,
              retry: { maxRetries: Math.min(20, Math.max(0, Number(event.target.value))) },
            }))
          }
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-failure`}>
          <Trans>On failure</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${id}-failure`}
          value={node.failurePolicy ?? "default"}
          disabled={readOnly}
          onValueChange={(value) =>
            onUpdate((current) => ({
              ...current,
              failurePolicy:
                value === "default" ? undefined : (value as WorkflowNode["failurePolicy"]),
            }))
          }
          options={[
            { value: "default", label: t`Definition default` },
            { value: "fail_fast", label: t`Stop the workflow` },
            { value: "continue", label: t`Continue other branches` },
            { value: "retry", label: t`Retry` },
            { value: "compensate", label: t`Compensate` },
          ]}
        />
      </Field>
      <Disclosure
        summary={
          <SectionHeading variant="label">
            <Trans>Mappings</Trans>
          </SectionHeading>
        }
      >
        <FieldGroup className="pt-2">
          {ioVersion === 2 ? (
            <p className="text-label text-muted-foreground">
              <Trans>
                Use {`{{ run.input.field }}`} or {`{{ nodes.predecessor.output.field }}`}. Output
                mappings read {`{{ output.field }}`}.
              </Trans>
            </p>
          ) : null}
          <JsonField
            label={<Trans>Input mapping</Trans>}
            value={node.inputMapping}
            readOnly={readOnly}
            onChange={(inputMapping) =>
              onUpdate((current) => ({
                ...current,
                inputMapping: inputMapping as WorkflowNode["inputMapping"],
              }))
            }
          />
          <JsonField
            label={<Trans>Output mapping</Trans>}
            value={node.outputMapping}
            readOnly={readOnly}
            onChange={(outputMapping) =>
              onUpdate((current) => ({
                ...current,
                outputMapping: outputMapping as WorkflowNode["outputMapping"],
              }))
            }
          />
        </FieldGroup>
      </Disclosure>
    </FieldGroup>
  );
}

function EdgeFields({
  definition,
  edge,
  readOnly,
  onUpdate,
  onDelete,
}: {
  definition: WorkflowDefinitionV1;
  edge: WorkflowFlowEdge;
  readOnly: boolean;
  onUpdate: (patch: EdgePatch) => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const source = definition.nodes.find((node) => node.nodeKey === edge.source);
  return (
    <FieldGroup>
      <Field>
        <FieldLabel>
          <Trans>Connection</Trans>
        </FieldLabel>
        <p className="text-body-sm text-muted-foreground">
          {edge.source} → {edge.target}
        </p>
      </Field>
      {source?.type === "condition" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-branch`}>
            <Trans>Branch</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${id}-branch`}
            value={edge.data?.when ?? "always"}
            disabled={readOnly}
            onValueChange={(value) =>
              onUpdate({ when: value === "always" ? undefined : (value as string) })
            }
            options={[
              { value: "always", label: t`Always` },
              { value: "true", label: t`When true` },
              { value: "false", label: t`When false` },
            ]}
          />
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${id}-join`}>
          <Trans>Join</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${id}-join`}
          value={edge.data?.joinPolicy ?? "all_success"}
          disabled={readOnly}
          onValueChange={(joinPolicy) =>
            onUpdate({ joinPolicy: joinPolicy as "all_success" | "any_success" })
          }
          options={[
            { value: "all_success", label: t`All incoming branches succeed` },
            { value: "any_success", label: t`Any incoming branch succeeds` },
          ]}
        />
      </Field>
      <Button variant="destructive" size="sm" disabled={readOnly} onClick={onDelete}>
        <Trans>Delete connection</Trans>
      </Button>
    </FieldGroup>
  );
}

export function WorkflowInspector({
  definition,
  name,
  onNameChange,
  readOnly,
  selectedNode,
  selectedEdge,
  issues,
  bots,
  onUpdateNode,
  onDeleteNode,
  onUpdateEdge,
  onDeleteEdge,
  onFocusIssue,
}: WorkflowInspectorProps) {
  const { t } = useLingui();
  const id = useId();
  return (
    <div className="space-y-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>
            <Trans>Name</Trans>
          </FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={120}
            disabled={readOnly}
            onChange={(event) => onNameChange(event.target.value)}
          />
        </Field>
      </FieldGroup>
      {selectedEdge ? (
        <section key={selectedEdge.id} className="space-y-3 border-t pt-3">
          <SectionHeading as="h2" variant="title">
            <Trans>Connection</Trans>
          </SectionHeading>
          <EdgeFields
            definition={definition}
            edge={selectedEdge}
            readOnly={readOnly}
            onUpdate={(patch) => onUpdateEdge(selectedEdge.id, patch)}
            onDelete={() => onDeleteEdge(selectedEdge.id)}
          />
        </section>
      ) : selectedNode ? (
        <section key={selectedNode.id} className="space-y-3 border-t pt-3">
          <div>
            <SectionHeading as="h2" variant="title">
              {workflowNodeTypeLabel(selectedNode.data.node.type)}
            </SectionHeading>
            <p className="text-label text-muted-foreground">{selectedNode.id}</p>
          </div>
          <NodeFields
            node={selectedNode.data.node}
            bots={bots}
            readOnly={readOnly}
            ioVersion={definition.ioVersion}
            onUpdate={(patch) => onUpdateNode(selectedNode.id, patch)}
          />
          <Button
            variant="destructive"
            size="sm"
            disabled={readOnly}
            onClick={() => onDeleteNode(selectedNode.id)}
          >
            <Trans>Delete node</Trans>
          </Button>
        </section>
      ) : null}
      <section className="space-y-2 border-t pt-3" aria-label={t`Checks`}>
        <SectionHeading as="h2" variant="label">
          <Trans>Checks</Trans>
        </SectionHeading>
        {issues.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No issues</Trans>
          </p>
        ) : (
          <ul className="space-y-1.5">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`}>
                <Button
                  variant="link"
                  size="inline"
                  className="whitespace-normal text-start text-body-sm text-destructive underline-offset-2"
                  onClick={() => onFocusIssue(issue.path)}
                >
                  {issue.message}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
