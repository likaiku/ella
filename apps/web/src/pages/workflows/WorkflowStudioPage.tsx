import "@xyflow/react/dist/style.css";
import "./workflow-canvas.css";
import type { WorkflowDefinitionV1, WorkflowNode, WorkflowNodeType } from "@ella/contracts";
import { parseWorkflowDefinition, validateWorkflowDefinition } from "@ella/contracts";
import {
  Button,
  buttonVariants,
  cn,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  SectionHeading,
  Spinner,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { Connection } from "@xyflow/react";
import {
  addEdge,
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import { ChevronLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";
import type { WorkflowFlowEdge, WorkflowFlowNode } from "./workflow-canvas-model";
import {
  addNodeToFlow,
  definitionToFlow,
  flowToDefinition,
  issueNodeKey,
  nodeKeysWithIssues,
  starterWorkflowDefinition,
  WORKFLOW_BUILDER_NODE_TYPES,
} from "./workflow-canvas-model";
import { workflowNodeTypes } from "./workflow-canvas-node";
import type { EdgePatch } from "./workflow-inspector";
import { WorkflowInspector } from "./workflow-inspector";
import { workflowNodeTypeLabel, workflowVersionStatusLabel } from "./workflow-labels";

export function WorkflowStudioPage() {
  return (
    <ReactFlowProvider>
      <WorkflowStudio />
    </ReactFlowProvider>
  );
}

type BaseDefinition = Omit<WorkflowDefinitionV1, "nodes" | "edges">;

const EMPTY_BASE: BaseDefinition = { schemaVersion: 1, ioVersion: 2 };

function WorkflowStudio() {
  const { t } = useLingui();
  const rail = useAppRail();
  const navigate = useNavigate();
  const { definitionId } = useParams<{ definitionId?: string }>();
  const queries = useSpaceQueries();
  const flow = useReactFlow<WorkflowFlowNode, WorkflowFlowEdge>();

  const list = useQuery(queries.workflows.list.queryOptions());
  const loadedQuery = useQuery(
    queries.workflows.get.queryOptions({
      input: definitionId ? { definitionId } : skipToken,
    }),
  );
  const bots = useQuery(queries.bots.list.queryOptions()).data ?? [];

  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<WorkflowFlowEdge>([]);
  const [base, setBase] = useState<BaseDefinition>(EMPTY_BASE);
  const [name, setName] = useState("");
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [loadFailure, setLoadFailure] = useState("");

  const loaded = loadedQuery.data;
  useEffect(() => {
    if (!loaded) return;
    const key = `${loaded.id}:${loaded.digest}`;
    if (key === loadedKey) return;
    let definition: WorkflowDefinitionV1;
    try {
      definition = parseWorkflowDefinition(loaded.definition);
    } catch {
      setLoadFailure(t`This workflow cannot be edited here.`);
      return;
    }
    const next = definitionToFlow(definition);
    const { nodes: _nodes, edges: _edges, ...rest } = definition;
    setLoadFailure("");
    setNodes(next.nodes);
    setEdges(next.edges);
    setBase(rest);
    setName(loaded.name);
    setLoadedKey(key);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  }, [loaded, loadedKey, setNodes, setEdges, t]);

  const definition = useMemo(() => flowToDefinition(nodes, edges, base), [nodes, edges, base]);
  const validation = useMemo(() => validateWorkflowDefinition(definition), [definition]);
  const invalidNodeKeys = useMemo(
    () => nodeKeysWithIssues(definition, validation.issues),
    [definition, validation],
  );
  const renderedNodes = useMemo(
    () =>
      nodes.map((node) =>
        invalidNodeKeys.has(node.id) === (node.data.issue === true)
          ? node
          : { ...node, data: { ...node.data, issue: invalidNodeKeys.has(node.id) } },
      ),
    [nodes, invalidNodeKeys],
  );

  const readOnly = loaded?.latestStatus === "published";
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = edges.find((edge) => edge.id === selectedEdgeId);
  const listKey = queries.workflows.list.key();
  const getKey = queries.workflows.get.key();

  const save = useSave({
    save: (_input, rpc) => {
      if (!definitionId) throw new Error(t`Save a new workflow first.`);
      return rpc.workflows.update({ definitionId, name: name.trim(), definition });
    },
    stale: [listKey, getKey],
  });
  const publish = useSave({
    save: async (_input, rpc) => {
      if (!definitionId) throw new Error(t`Save a new workflow first.`);
      const report = await rpc.workflows.validate({ definition });
      if (!report.ok) throw new Error(report.blocked.map((issue) => issue.message).join("; "));
      return rpc.workflows.publish({ definitionId });
    },
    stale: [listKey, getKey],
  });
  const create = useSave({
    save: (input: { name: string }, rpc) =>
      rpc.workflows.create({ name: input.name, definition: starterWorkflowDefinition() }),
    stale: [listKey],
    onSaved: (saved) => {
      setCreating(false);
      navigate(`/app/workflows/${saved.id}`);
    },
  });

  function addNode(type: WorkflowNodeType) {
    if (readOnly) return;
    const next = addNodeToFlow(nodes, definition, type);
    setNodes(next.nodes);
    setSelectedNodeId(next.node.id);
    setSelectedEdgeId(null);
    void flow.setCenter(next.node.position.x + 104, next.node.position.y + 40, {
      zoom: 1,
      duration: 250,
    });
  }

  function updateNode(nodeKey: string, patch: (node: WorkflowNode) => WorkflowNode) {
    setNodes((current) =>
      current.map((node) =>
        node.id === nodeKey
          ? { ...node, data: { ...node.data, node: patch(node.data.node) } }
          : node,
      ),
    );
  }

  function deleteNode(nodeKey: string) {
    setNodes((current) => current.filter((node) => node.id !== nodeKey));
    setEdges((current) =>
      current.filter((edge) => edge.source !== nodeKey && edge.target !== nodeKey),
    );
    setSelectedNodeId(null);
  }

  function updateEdge(edgeId: string, patch: EdgePatch) {
    setEdges((current) =>
      current.map((edge) => {
        if (edge.id !== edgeId) return edge;
        const when = patch.when;
        return {
          ...edge,
          label: when === "true" ? "true" : when === "false" ? "false" : undefined,
          data: { ...edge.data, ...patch },
        };
      }),
    );
  }

  function deleteEdge(edgeId: string) {
    setEdges((current) => current.filter((edge) => edge.id !== edgeId));
    setSelectedEdgeId(null);
  }

  function focusIssue(path: readonly (string | number)[]) {
    const key = issueNodeKey(definition, path);
    const node = nodes.find((entry) => entry.id === key);
    if (!node) return;
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    void flow.setCenter(node.position.x + 104, node.position.y + 40, {
      zoom: 1.1,
      duration: 250,
    });
  }

  const actionError = save.error ?? publish.error;
  const loadError = loadFailure || (loadedQuery.error ? errorText(loadedQuery.error) : "");
  const saving = save.pending || publish.pending;

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <div className="flex min-w-fit flex-1 items-center gap-1">
          <IconTooltip label={t`Back`}>
            <Link
              to="/app"
              aria-label={t`Back`}
              className={buttonVariants({
                variant: "ghost",
                size: "icon",
                className: `app-no-drag text-muted-foreground ${rail ? "md:hidden" : ""}`,
              })}
            >
              <ChevronLeft />
            </Link>
          </IconTooltip>
          <h1 className="font-medium">
            <Trans>Workflows</Trans>
          </h1>
          {loaded ? (
            <span className="rounded-full border px-2 py-0.5 text-label text-muted-foreground">
              {workflowVersionStatusLabel(loaded.latestStatus)}
            </span>
          ) : null}
        </div>
        <Link
          to="/app/workflows/runs"
          className={buttonVariants({ variant: "ghost", size: "sm", className: "app-no-drag" })}
        >
          <Trans>Runs</Trans>
        </Link>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="outline" size="sm" className="app-no-drag" />}
            disabled={!definitionId || readOnly}
          >
            <Plus />
            <Trans>Add node</Trans>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {WORKFLOW_BUILDER_NODE_TYPES.map((type) => (
              <DropdownMenuItem key={type} onClick={() => addNode(type)}>
                {workflowNodeTypeLabel(type)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="outline"
          size="sm"
          className="app-no-drag"
          disabled={
            !definitionId || readOnly || saving || validation.status !== "ok" || !name.trim()
          }
          onClick={() => save.run()}
        >
          <Trans>Save</Trans>
        </Button>
        <Button
          size="sm"
          className="app-no-drag"
          disabled={
            !definitionId || readOnly || saving || validation.status !== "ok" || !name.trim()
          }
          onClick={() => publish.run()}
        >
          <Trans>Publish</Trans>
        </Button>
      </header>
      {loadError || actionError || list.error ? (
        <p role="alert" className="border-b px-4 py-2 text-body text-destructive">
          {loadError || (actionError ? errorText(actionError) : "") || errorText(list.error)}
        </p>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        <aside className="hidden w-60 shrink-0 flex-col overflow-y-auto border-e p-2 lg:flex">
          <div className="flex items-center justify-between gap-2 px-1 pb-2">
            <SectionHeading as="h2" variant="label">
              <Trans>Definitions</Trans>
            </SectionHeading>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setNewName("");
                create.reset();
                setCreating(true);
              }}
            >
              <Plus />
              <Trans>New</Trans>
            </Button>
          </div>
          {list.isLoading ? (
            <Spinner className="mx-auto mt-4" />
          ) : list.data && list.data.length > 0 ? (
            <nav className="space-y-0.5">
              {list.data.map((row) => (
                <Link
                  key={row.id}
                  to={`/app/workflows/${row.id}`}
                  className={cn(
                    "flex flex-col rounded-lg px-2 py-1.5 text-body hover:bg-accent",
                    row.id === definitionId && "bg-accent",
                  )}
                >
                  <span className="truncate">{row.name}</span>
                  <span className="text-label text-muted-foreground">
                    {workflowVersionStatusLabel(row.latestStatus)}
                  </span>
                </Link>
              ))}
            </nav>
          ) : (
            <p className="px-2 text-body-sm text-muted-foreground">
              <Trans>No workflows yet</Trans>
            </p>
          )}
        </aside>
        <main className="workflow-canvas relative min-h-0 min-w-0 flex-1">
          {definitionId ? (
            <ReactFlow
              nodes={renderedNodes}
              edges={edges}
              nodeTypes={workflowNodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodesDelete={(deleted) =>
                setEdges((current) =>
                  current.filter(
                    (edge) =>
                      !deleted.some((node) => node.id === edge.source || node.id === edge.target),
                  ),
                )
              }
              onConnect={(connection: Connection) => {
                if (readOnly || connection.source === connection.target) return;
                setEdges((current) =>
                  addEdge<WorkflowFlowEdge>(
                    {
                      ...connection,
                      type: "smoothstep",
                      markerEnd: { type: MarkerType.ArrowClosed },
                      data: {},
                    },
                    current,
                  ),
                );
              }}
              onNodeClick={(_, node) => {
                setSelectedNodeId(node.id);
                setSelectedEdgeId(null);
              }}
              onEdgeClick={(_, edge) => {
                setSelectedEdgeId(edge.id);
                setSelectedNodeId(null);
              }}
              onPaneClick={() => {
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
              }}
              nodesDraggable={!readOnly}
              nodesConnectable={!readOnly}
              edgesReconnectable={!readOnly}
              deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}
              fitView
              minZoom={0.3}
              maxZoom={1.6}
            >
              <Background color="var(--border)" gap={20} />
              <Controls showInteractive={false} />
            </ReactFlow>
          ) : (
            <div className="grid h-full place-items-center p-6 text-center">
              <div className="flex flex-col items-center gap-3">
                <p className="text-body text-muted-foreground">
                  <Trans>Select a workflow or create one.</Trans>
                </p>
                <Button
                  onClick={() => {
                    setNewName("");
                    create.reset();
                    setCreating(true);
                  }}
                >
                  <Plus />
                  <Trans>New workflow</Trans>
                </Button>
              </div>
            </div>
          )}
          {definitionId && loadedQuery.isLoading ? (
            <div className="absolute inset-0 grid place-items-center bg-background/60">
              <Spinner />
            </div>
          ) : null}
        </main>
        <aside className="hidden w-80 shrink-0 overflow-y-auto border-s p-3 md:block">
          {definitionId && loadedKey ? (
            <WorkflowInspector
              definition={definition}
              name={name}
              onNameChange={setName}
              readOnly={readOnly}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              issues={validation.issues}
              bots={bots}
              onUpdateNode={updateNode}
              onDeleteNode={deleteNode}
              onUpdateEdge={updateEdge}
              onDeleteEdge={deleteEdge}
              onFocusIssue={focusIssue}
            />
          ) : null}
        </aside>
      </div>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>New workflow</Trans>
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (create.pending || !newName.trim()) return;
              create.run({ name: newName.trim() });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="workflow-new-name">
                  <Trans>Name</Trans>
                </FieldLabel>
                <Input
                  id="workflow-new-name"
                  value={newName}
                  maxLength={120}
                  autoFocus
                  onChange={(event) => setNewName(event.target.value)}
                />
              </Field>
              <div className="flex justify-end">
                <Button type="submit" disabled={create.pending || !newName.trim()}>
                  <Trans>Create</Trans>
                </Button>
              </div>
            </FieldGroup>
          </form>
          {create.error ? (
            <p role="alert" className="text-body-sm text-destructive">
              {errorText(create.error)}
            </p>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
