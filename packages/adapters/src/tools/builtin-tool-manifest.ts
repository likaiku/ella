import type { ConnectorTool, ToolManifest } from "@ella/adapter-kit";
import { ToolManifestSchema } from "@ella/adapter-kit";

type ManifestDeclaration = Omit<ToolManifest, "manifestVersion" | "provenance">;

const internal = { kind: "internal", id: "bot" } as const;
const workspace = { kind: "workspace", argument: "path" } as const;
const user = { kind: "user", id: "owner" } as const;

const unknownBoundary: ManifestDeclaration = {
  risk: "L4",
  effect: "unknown",
  destinations: [],
  secretRequirements: [],
  sandboxRequirements: [],
};

const sideEffectFreeControl: ManifestDeclaration = {
  risk: "L0",
  effect: "none",
  destinations: [],
  secretRequirements: [],
  sandboxRequirements: [],
};

function boundary(
  risk: ToolManifest["risk"],
  effect: ToolManifest["effect"],
  destinations: ToolManifest["destinations"],
  secretRequirements: ToolManifest["secretRequirements"] = [],
  sandboxRequirements: ToolManifest["sandboxRequirements"] = [],
): ManifestDeclaration {
  return { risk, effect, destinations, secretRequirements, sandboxRequirements };
}

const bot = { kind: "bot", id: "current" } as const;
const space = { kind: "space", id: "current" } as const;
const thread = { kind: "thread", id: "current" } as const;
const computer = { kind: "computer", id: "current" } as const;
const browser = { kind: "browser", id: "current" } as const;
const networkRead: ToolManifest["sandboxRequirements"] = [{ kind: "network", access: "read" }];
const networkWrite: ToolManifest["sandboxRequirements"] = [{ kind: "network", access: "write" }];
const calendarConnection: ToolManifest["secretRequirements"] = [
  { kind: "connection", name: "bot-calendar" },
];
const reminderConnection: ToolManifest["secretRequirements"] = [
  { kind: "connection", name: "bot-reminders" },
];

const declarations: Record<string, ManifestDeclaration> = {
  find_tool: sideEffectFreeControl,
  request_takeover: sideEffectFreeControl,
  connect_agent: {
    risk: "L3",
    effect: "state_change",
    destinations: [{ kind: "connection", argument: "address" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  respond_agent_connection: {
    risk: "L3",
    effect: "state_change",
    destinations: [{ kind: "connection", id: "pending" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  message_agent: {
    risk: "L3",
    effect: "message_send",
    destinations: [{ kind: "connection", argument: "address" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  list_files: {
    risk: "L0",
    effect: "read",
    destinations: [workspace],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "workspace", access: "read" }],
  },
  read_file: {
    risk: "L0",
    effect: "read",
    destinations: [workspace],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "workspace", access: "read" }],
  },
  write_file: {
    risk: "L1",
    effect: "workspace_write",
    destinations: [workspace],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "workspace", access: "write" }],
  },
  attach_file: {
    risk: "L1",
    effect: "workspace_write",
    destinations: [workspace],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "workspace", access: "read" }],
  },
  ask_user: sideEffectFreeControl,
  message_user: {
    risk: "L3",
    effect: "message_send",
    destinations: [user],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  web_search: {
    risk: "L2",
    effect: "external_read",
    destinations: [{ kind: "external_service", service: "web-search" }],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "network", access: "read" }],
  },
  service_search: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  cloud_agent_status: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  cloud_agent_cancel: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "run", argument: "id" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  list_secrets: {
    risk: "L4",
    effect: "secret_access",
    destinations: [{ kind: "secret", id: "bot" }],
    secretRequirements: [{ kind: "secret", name: "bot-credentials" }],
    sandboxRequirements: [],
  },
  request_secret: {
    risk: "L4",
    effect: "secret_access",
    destinations: [],
    destinationAlternatives: [
      [
        { kind: "secret", argument: "credential.name" },
        {
          kind: "external_service",
          service: "web",
          argument: "credential.origin",
          omitWhen: {
            argument: "credential.auth.type",
            values: ["command", "card", "contact"],
          },
        },
      ],
      [{ kind: "connection", argument: "connectionId" }],
      [{ kind: "external_service", service: "web", argument: "oneTimeCode.origin" }],
    ],
    secretRequirements: [{ kind: "secret", argument: "credential.name" }],
    sandboxRequirements: networkWrite,
  },
  generate_secret: {
    risk: "L4",
    effect: "secret_access",
    destinations: [{ kind: "secret", argument: "name" }],
    secretRequirements: [{ kind: "secret", argument: "name" }],
    sandboxRequirements: [],
  },
  forget_secret: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "secret", argument: "name" }],
    secretRequirements: [{ kind: "secret", argument: "name" }],
    sandboxRequirements: [],
  },
  remove_mcp_server: {
    risk: "L4",
    effect: "system_config",
    destinations: [{ kind: "space", id: "current" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  claim_email_address: {
    risk: "L3",
    effect: "state_change",
    destinations: [{ kind: "bot", id: "current" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  send_email: {
    risk: "L3",
    effect: "message_send",
    destinations: [{ kind: "external_service", service: "email", argument: "to" }],
    secretRequirements: [{ kind: "connection", name: "bot-email" }],
    sandboxRequirements: [{ kind: "network", access: "write" }],
  },
  delete_email: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "bot", id: "current" }],
    secretRequirements: [{ kind: "connection", name: "bot-email" }],
    sandboxRequirements: [{ kind: "network", access: "write" }],
  },
  task_catalog: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  scratchpad_list: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  scratchpad_remove: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "internal", argument: "itemId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  board_tickets: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  ticket_get: {
    risk: "L0",
    effect: "read",
    destinations: [{ kind: "internal", argument: "ref" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  ticket_comment: {
    risk: "L3",
    effect: "message_send",
    destinations: [{ kind: "internal", argument: "id" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  delivery_finding: {
    risk: "L1",
    effect: "state_change",
    destinations: [{ kind: "internal", argument: "handoffId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  delivery_unaddressed: {
    risk: "L1",
    effect: "state_change",
    destinations: [{ kind: "internal", argument: "handoffId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  schedule_list: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  schedule_cancel: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "internal", argument: "routineId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  end_call: {
    risk: "L1",
    effect: "state_change",
    destinations: [{ kind: "run", id: "current" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  call_user: {
    risk: "L3",
    effect: "message_send",
    destinations: [user],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  skill_read: {
    risk: "L0",
    effect: "read",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  skill_delete: {
    risk: "L4",
    effect: "state_change",
    destinations: [internal],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  archive_bot: {
    risk: "L4",
    effect: "state_change",
    destinations: [{ kind: "bot", argument: "botId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  message_bot: {
    risk: "L3",
    effect: "message_send",
    destinations: [{ kind: "bot", argument: "botId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  post_to_group: {
    risk: "L3",
    effect: "message_send",
    destinations: [{ kind: "internal", argument: "groupId" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  create_group: boundary("L4", "delegation", [
    { kind: "bot", id: "managed-bots" },
    { kind: "internal", id: "group-scheduler" },
  ]),
  update_group: boundary("L4", "delegation", [
    { kind: "internal", argument: "group_id" },
    { kind: "bot", id: "managed-bots" },
  ]),
  organize_bot: boundary("L3", "state_change", [
    { kind: "bot", argument: "bot_id" },
    { kind: "internal", argument: "group_id" },
    { kind: "internal", id: "bot-sections" },
  ]),
  update_preferences: boundary("L3", "system_config", [
    user,
    { kind: "internal", id: "account-routines" },
  ]),
  feedback: {
    risk: "L3",
    effect: "message_send",
    destinations: [user],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  generate_image: boundary("L3", "external_write", [
    { kind: "external_service", service: "media-generation", id: "deployment" },
    thread,
  ]),
  generate_video: boundary("L3", "external_write", [
    { kind: "external_service", service: "media-generation", id: "deployment" },
    thread,
  ]),
  computer_observe: boundary("L2", "read", [computer], [], [{ kind: "computer", access: "read" }]),
  computer_act: boundary(
    "L4",
    "computer_control",
    [computer],
    [],
    [{ kind: "computer", access: "control" }],
  ),
  shell: boundary(
    "L4",
    "computer_control",
    [
      computer,
      { kind: "workspace", id: "bot-workspace" },
      { kind: "external_service", service: "shell-network", id: "arbitrary" },
    ],
    [{ kind: "credential", name: "bot-command-variables" }],
    [
      { kind: "host_process", access: "execute" },
      { kind: "workspace", access: "write" },
      ...networkWrite,
    ],
  ),
  user_computer_list: boundary("L2", "read", [{ kind: "computer", id: "owner-computers" }]),
  user_computer_shell: boundary(
    "L4",
    "computer_control",
    [
      { kind: "computer", id: "owner-computers" },
      { kind: "external_service", service: "shell-network", id: "arbitrary" },
    ],
    [{ kind: "credential", name: "user-computer-access" }],
    [{ kind: "computer", access: "execute" }, ...networkWrite],
  ),
  browser_navigate: boundary(
    "L3",
    "external_write",
    [browser, { kind: "external_service", service: "web", argument: "url" }],
    [],
    [{ kind: "browser", access: "control" }, ...networkRead],
  ),
  browser_snapshot: boundary("L2", "read", [browser], [], [{ kind: "browser", access: "read" }]),
  browser_act: boundary(
    "L4",
    "computer_control",
    [browser, { kind: "workspace", id: "bot-workspace" }],
    [{ kind: "credential", name: "browser-vault" }],
    [
      { kind: "browser", access: "control" },
      { kind: "workspace", access: "read" },
      ...networkWrite,
    ],
  ),
  user_computer_observe: boundary(
    "L3",
    "read",
    [{ kind: "computer", id: "owner-computers" }],
    [],
    [{ kind: "computer", access: "read" }],
  ),
  user_computer_act: boundary(
    "L4",
    "computer_control",
    [{ kind: "computer", id: "owner-computers" }],
    [],
    [{ kind: "computer", access: "control" }],
  ),
  open_path: boundary(
    "L3",
    "computer_control",
    [computer, { kind: "workspace", argument: "path" }],
    [],
    [
      { kind: "computer", access: "control" },
      { kind: "workspace", access: "read" },
    ],
  ),
  launch_app: boundary(
    "L3",
    "computer_control",
    [computer],
    [],
    [{ kind: "computer", access: "control" }],
  ),
  connect_app: boundary(
    "L3",
    "state_change",
    [
      thread,
      { kind: "connection", argument: "app" },
      { kind: "external_service", service: "app-catalog", argument: "app" },
    ],
    [],
    networkRead,
  ),
  secret_request: boundary(
    "L4",
    "external_write",
    [
      { kind: "secret", argument: "name" },
      { kind: "external_service", service: "web", argument: "url" },
    ],
    [{ kind: "secret", argument: "name" }],
    networkWrite,
  ),
  render_plot: boundary(
    "L1",
    "workspace_write",
    [{ kind: "workspace", id: "bot-workspace" }, thread],
    [],
    [{ kind: "workspace", access: "write" }],
  ),
  save_page: boundary("L3", "state_change", [bot]),
  add_mcp_server: boundary(
    "L4",
    "system_config",
    [space, { kind: "external_service", service: "mcp", argument: "endpoint" }],
    [],
    networkRead,
  ),
  remember: boundary("L1", "memory_write", [bot]),
  save_shared_memory: boundary("L2", "memory_write", [space]),
  delete_shared_memory: boundary("L3", "memory_write", [space]),
  search_history: boundary("L2", "read", [{ kind: "internal", id: "authorized-chat-history" }]),
  read_history: boundary("L2", "read", [{ kind: "internal", id: "authorized-chat-history" }]),
  read_email: boundary("L2", "read", [bot], [{ kind: "connection", name: "bot-email" }]),
  recall_memory: boundary("L1", "read", [bot]),
  reflect_memory: boundary("L2", "read", [bot]),
  save_memory: boundary("L1", "memory_write", [bot]),
  forget_memory: boundary("L3", "memory_write", [bot]),
  web_fetch: boundary(
    "L2",
    "external_read",
    [{ kind: "external_service", service: "web", argument: "url" }],
    [],
    networkRead,
  ),
  service_call: boundary(
    "L4",
    "payment",
    [{ kind: "external_service", service: "service", argument: "service" }],
    [],
    networkWrite,
  ),
  cloud_agent_launch: boundary("L4", "delegation", [
    { kind: "external_service", service: "cloud-agent", id: "connected" },
    thread,
  ]),
  cloud_agent_reply: boundary("L4", "delegation", [{ kind: "internal", argument: "id" }]),
  request_purchase: boundary(
    "L4",
    "payment",
    [{ kind: "external_service", service: "web", argument: "merchantUrl" }],
    [{ kind: "credential", name: "purchase-wallet" }],
    networkWrite,
  ),
  purchase_status: boundary(
    "L2",
    "read",
    [{ kind: "internal", argument: "id" }],
    [{ kind: "credential", name: "purchase-wallet" }],
  ),
  paid_request: boundary(
    "L4",
    "payment",
    [{ kind: "external_service", service: "web", argument: "url" }],
    [{ kind: "credential", name: "purchase-wallet" }],
    networkWrite,
  ),
  scratchpad_add: boundary("L1", "memory_write", [bot]),
  scratchpad_update: boundary("L2", "memory_write", [{ kind: "internal", argument: "itemId" }]),
  scratchpad_complete: boundary("L2", "memory_write", [{ kind: "internal", argument: "itemId" }]),
  ticket_create: boundary("L3", "state_change", [{ kind: "internal", id: "space-board" }]),
  ticket_update: boundary("L3", "state_change", [{ kind: "internal", argument: "id" }]),
  delivery_close: boundary("L3", "state_change", [{ kind: "internal", argument: "handoffId" }]),
  schedule_create: boundary(
    "L4",
    "delegation",
    [bot, { kind: "internal", id: "routine-scheduler" }],
    [{ kind: "credential", name: "routine-watch-credentials" }],
    [
      { kind: "host_process", access: "execute" },
      { kind: "workspace", access: "read" },
      ...networkRead,
    ],
  ),
  schedule_update: boundary(
    "L4",
    "system_config",
    [
      { kind: "internal", argument: "routineId" },
      { kind: "bot", id: "managed-bots" },
    ],
    [{ kind: "credential", name: "routine-watch-credentials" }],
    [
      { kind: "host_process", access: "execute" },
      { kind: "workspace", access: "read" },
      ...networkRead,
    ],
  ),
  skill_create: boundary("L3", "state_change", [bot]),
  skill_update: boundary("L3", "state_change", [bot]),
  run_subagent: boundary("L4", "delegation", [{ kind: "run", id: "current" }]),
  create_space: boundary("L4", "system_config", [{ kind: "space", id: "new" }]),
  spawn_bot: boundary("L4", "delegation", [space, { kind: "bot", id: "new" }]),
  update_bot: boundary("L4", "system_config", [{ kind: "bot", id: "managed-bots" }]),
  list_fleet: boundary("L2", "read", [space]),
  set_child_instructions: boundary("L4", "system_config", [{ kind: "bot", id: "managed-bots" }]),
  set_child_bot_model: boundary("L4", "system_config", [{ kind: "bot", id: "managed-bots" }]),
  create_child_routine: boundary("L4", "delegation", [
    { kind: "bot", id: "managed-bots" },
    { kind: "internal", id: "routine-scheduler" },
  ]),
  handoff_to_bot: boundary(
    "L4",
    "delegation",
    [
      { kind: "bot", id: "managed-bots" },
      { kind: "internal", id: "current-group" },
    ],
    [],
    [{ kind: "workspace", access: "read" }],
  ),
  list_calendars: boundary(
    "L1",
    "read",
    [{ kind: "internal", id: "owner-personal-calendars" }],
    calendarConnection,
  ),
  list_calendar_events: boundary(
    "L2",
    "read",
    [{ kind: "internal", id: "owner-personal-calendars" }],
    calendarConnection,
  ),
  create_calendar_event: boundary(
    "L3",
    "external_write",
    [{ kind: "internal", id: "owner-personal-calendars" }],
    calendarConnection,
  ),
  list_reminders: boundary(
    "L1",
    "read",
    [{ kind: "internal", id: "owner-reminders" }],
    reminderConnection,
  ),
  create_reminder: boundary(
    "L3",
    "external_write",
    [{ kind: "internal", id: "owner-reminders" }],
    reminderConnection,
  ),
  complete_reminder: boundary(
    "L3",
    "external_write",
    [{ kind: "internal", id: "owner-reminders" }],
    reminderConnection,
  ),
  read_meeting_transcript: boundary("L2", "read", [{ kind: "internal", id: "chat-meetings" }]),
};

export function withBuiltinManifest(tool: ConnectorTool): ConnectorTool {
  const parsed = ToolManifestSchema.safeParse({
    manifestVersion: 1,
    provenance: { source: "builtin", id: tool.name },
    ...(declarations[tool.name] ?? unknownBoundary),
  });
  if (!parsed.success)
    throw new Error(`Invalid built-in tool manifest for ${tool.name}`, { cause: parsed.error });
  const manifest = parsed.data;
  const clone = Object.create(Object.getPrototypeOf(tool)) as ConnectorTool;
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(tool));
  Object.defineProperty(clone, "manifest", { value: manifest, enumerable: true });
  return clone;
}

export function withBuiltinManifests(tools: readonly ConnectorTool[]): ConnectorTool[] {
  return tools.map(withBuiltinManifest);
}
