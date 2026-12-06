import { ToolManifestSchema } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import {
  agentConnectionTools,
  bridgeToolDefinitions,
  builtinAgentTools,
  computerModeToolDefinition,
  FIND_TOOL,
  USE_TOOL,
} from "./builtin.tool-definition.js";
import { assertAdvertisedTools } from "./tool-advertisement.js";

const thread = { kind: "thread", id: "current" } as const;
const user = { kind: "user", id: "owner" } as const;

const classifiedBoundaries = {
  computer_act: ["L4", "computer_control"],
  shell: ["L4", "computer_control"],
  user_computer_shell: ["L4", "computer_control"],
  generate_image: ["L3", "external_write"],
  generate_video: ["L3", "external_write"],
  computer_observe: ["L2", "read"],
  browser_navigate: ["L3", "external_write"],
  browser_snapshot: ["L2", "read"],
  browser_act: ["L4", "computer_control"],
  user_computer_observe: ["L3", "read"],
  user_computer_act: ["L4", "computer_control"],
  open_path: ["L3", "computer_control"],
  launch_app: ["L3", "computer_control"],
  secret_request: ["L4", "external_write"],
  render_plot: ["L1", "workspace_write"],
  save_page: ["L3", "state_change"],
  add_mcp_server: ["L4", "system_config"],
  remember: ["L1", "memory_write"],
  save_shared_memory: ["L2", "memory_write"],
  delete_shared_memory: ["L3", "memory_write"],
  search_history: ["L2", "read"],
  read_history: ["L2", "read"],
  read_email: ["L2", "read"],
  recall_memory: ["L1", "read"],
  reflect_memory: ["L2", "read"],
  save_memory: ["L1", "memory_write"],
  forget_memory: ["L3", "memory_write"],
  web_fetch: ["L2", "external_read"],
  service_call: ["L4", "payment"],
  cloud_agent_launch: ["L4", "delegation"],
  cloud_agent_reply: ["L4", "delegation"],
  purchase_status: ["L2", "read"],
  paid_request: ["L4", "payment"],
  scratchpad_add: ["L1", "memory_write"],
  scratchpad_update: ["L2", "memory_write"],
  scratchpad_complete: ["L2", "memory_write"],
  ticket_create: ["L3", "state_change"],
  ticket_update: ["L3", "state_change"],
  delivery_close: ["L3", "state_change"],
  schedule_create: ["L4", "delegation"],
  schedule_update: ["L4", "system_config"],
  skill_create: ["L3", "state_change"],
  skill_update: ["L3", "state_change"],
  run_subagent: ["L4", "delegation"],
  spawn_bot: ["L4", "delegation"],
  update_bot: ["L4", "system_config"],
  list_fleet: ["L2", "read"],
  set_child_instructions: ["L4", "system_config"],
  create_child_routine: ["L4", "delegation"],
  handoff_to_bot: ["L4", "delegation"],
  list_calendars: ["L1", "read"],
  list_calendar_events: ["L2", "read"],
  list_reminders: ["L1", "read"],
  create_calendar_event: ["L3", "external_write"],
  create_reminder: ["L3", "external_write"],
  complete_reminder: ["L3", "external_write"],
  read_meeting_transcript: ["L2", "read"],
  connect_app: ["L3", "state_change"],
  request_secret: ["L4", "secret_access"],
  user_computer_list: ["L2", "read"],
  create_space: ["L4", "system_config"],
  create_group: ["L4", "delegation"],
  update_group: ["L4", "delegation"],
  organize_bot: ["L3", "state_change"],
  set_child_bot_model: ["L4", "system_config"],
  update_preferences: ["L3", "system_config"],
  request_purchase: ["L4", "payment"],
} satisfies Record<string, [string, string]>;

const serverOwnedBoundaries = {
  connect_app: {
    destinations: [
      thread,
      { kind: "connection", argument: "app" },
      { kind: "external_service", service: "app-catalog", argument: "app" },
    ],
    secretRequirements: [],
    sandboxRequirements: [{ kind: "network", access: "read" }],
  },
  request_secret: {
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
    sandboxRequirements: [{ kind: "network", access: "write" }],
  },
  user_computer_list: {
    destinations: [{ kind: "computer", id: "owner-computers" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  create_space: {
    destinations: [{ kind: "space", id: "new" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  create_group: {
    destinations: [
      { kind: "bot", id: "managed-bots" },
      { kind: "internal", id: "group-scheduler" },
    ],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  update_group: {
    destinations: [
      { kind: "internal", argument: "group_id" },
      { kind: "bot", id: "managed-bots" },
    ],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  organize_bot: {
    destinations: [
      { kind: "bot", argument: "bot_id" },
      { kind: "internal", argument: "group_id" },
      { kind: "internal", id: "bot-sections" },
    ],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  set_child_bot_model: {
    destinations: [{ kind: "bot", id: "managed-bots" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  update_preferences: {
    destinations: [user, { kind: "internal", id: "account-routines" }],
    secretRequirements: [],
    sandboxRequirements: [],
  },
  request_purchase: {
    destinations: [{ kind: "external_service", service: "web", argument: "merchantUrl" }],
    secretRequirements: [{ kind: "credential", name: "purchase-wallet" }],
    sandboxRequirements: [{ kind: "network", access: "write" }],
  },
} satisfies Record<string, unknown>;

describe("runtime control tool manifests", () => {
  it.each(["ask_user", "request_takeover"])("marks %s as a side-effect-free control", (name) => {
    expect(builtinAgentTools.find((tool) => tool.name === name)?.manifest).toMatchObject({
      risk: "L0",
      effect: "none",
      destinations: [],
      secretRequirements: [],
      sandboxRequirements: [],
    });
  });

  it("classifies discovery separately from opaque delegation", () => {
    const tools = bridgeToolDefinitions("generate_image");
    expect(tools.find((tool) => tool.name === FIND_TOOL)?.manifest).toMatchObject({
      provenance: { source: "builtin", id: FIND_TOOL },
      risk: "L0",
      effect: "none",
      destinations: [],
    });
    expect(tools.find((tool) => tool.name === USE_TOOL)?.manifest).toMatchObject({
      risk: "L4",
      effect: "unknown",
    });
  });

  it("classifies computer-mode handoff and agent messaging conservatively", () => {
    expect(computerModeToolDefinition(true).manifest).toMatchObject({
      risk: "L4",
      effect: "unknown",
    });
    expect(
      agentConnectionTools.find((tool) => tool.name === "message_agent")?.manifest,
    ).toMatchObject({
      risk: "L3",
      effect: "message_send",
    });
    for (const tool of agentConnectionTools) expect(tool.manifest).toBeDefined();
  });
});

describe("canonical builtin tool manifests", () => {
  it("gives every canonical tool a valid server-authored manifest", () => {
    expect(builtinAgentTools.length).toBeGreaterThan(0);
    for (const tool of builtinAgentTools) {
      expect(ToolManifestSchema.safeParse(tool.manifest).success, tool.name).toBe(true);
      expect(tool.manifest?.provenance.source).toBe("builtin");
    }
  });

  it("classifies every canonical tool instead of falling back to unknown", () => {
    const unclassified = builtinAgentTools.filter((tool) => tool.manifest?.effect === "unknown");
    expect(unclassified.map((tool) => tool.name)).toEqual([]);
  });

  it("keeps canonical tool names unique", () => {
    const names = builtinAgentTools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("can compile every declared canonical schema without weakening it", () => {
    for (const tool of builtinAgentTools) {
      expect(() => assertAdvertisedTools([tool]), tool.name).not.toThrow();
    }
  });

  it.each(Object.entries(classifiedBoundaries))(
    "classifies %s by its server-owned effects",
    (name, [risk, effect]) => {
      const tool = builtinAgentTools.find((candidate) => candidate.name === name);
      expect(tool?.manifest).toMatchObject({ risk, effect });
      const destinations = tool?.manifest?.destinations.length ?? 0;
      const alternatives = tool?.manifest?.destinationAlternatives?.length ?? 0;
      expect(destinations + alternatives).toBeGreaterThan(0);
    },
  );

  it.each(Object.entries(serverOwnedBoundaries))(
    "declares %s's server-owned destinations, secrets and sandbox access",
    (name, boundary) => {
      const tool = builtinAgentTools.find((candidate) => candidate.name === name);
      expect(tool?.manifest).toMatchObject(boundary);
    },
  );

  it("binds generated secrets to their actual name argument", () => {
    expect(
      builtinAgentTools.find((tool) => tool.name === "generate_secret")?.manifest,
    ).toMatchObject({
      destinations: [{ kind: "secret", argument: "name" }],
      secretRequirements: [{ kind: "secret", argument: "name" }],
    });
  });
});
