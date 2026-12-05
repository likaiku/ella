import { cn } from "@ella/ui-web";
import type { NodeProps } from "@xyflow/react";
import { Handle, Position } from "@xyflow/react";
import { memo } from "react";
import type { WorkflowFlowNode } from "./workflow-canvas-model";
import { workflowNodeTypeLabel } from "./workflow-labels";

/** A workflow node's canvas face: its type, its stable key, and its connection points. */
function WorkflowCanvasNode({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const issue = data.issue === true;
  return (
    <div
      data-testid={`workflow-node-${data.node.nodeKey}`}
      aria-invalid={issue || undefined}
      className={cn(
        "w-52 rounded-xl border bg-card px-3 py-2 text-card-foreground shadow-sm",
        issue ? "border-destructive" : "border-border",
        selected && "ring-2 ring-ring",
      )}
    >
      <Handle type="target" position={Position.Left} className="bg-border" />
      <p className="truncate font-medium">{workflowNodeTypeLabel(data.node.type)}</p>
      <p className="truncate text-label text-muted-foreground">{data.node.nodeKey}</p>
      <Handle type="source" position={Position.Right} className="bg-border" />
    </div>
  );
}

export const workflowNodeTypes = { workflow: memo(WorkflowCanvasNode) };
