import type {
  AdapterContext,
  ConnectedConnector,
  ConnectorCall,
  ConnectorEvent,
  ConnectorProvider,
  ConnectorTool,
  ManagedConnectorProvider,
} from "@ella/adapter-kit";
import { getLogger } from "@ella/logging";
import type { ComposioProvider } from "../providers/integration/composio/composio-connector.js";
import { sanitizeIntegrationError } from "../providers/integration/composio/composio-connector.js";
import { integrationToolManifest } from "../tools/connector-tool-manifest.js";

/**
 * The connector a request, card or tool call means when it names none. Stored cards and older
 * clients predate connector ids, so this cannot change.
 */
export const DEFAULT_CONNECTOR_ID = "composio";

export class ConnectorRegistry implements ConnectorProvider {
  readonly defaultConnectorId = DEFAULT_CONNECTOR_ID;
  private readonly providers = new Map<string, ConnectorProvider>();

  constructor(providers: ConnectorProvider[]) {
    for (const provider of providers) {
      const id = provider.describe().id;
      if (this.providers.has(id)) throw new Error(`Duplicate connector id ${id}`);
      this.providers.set(id, provider);
    }
  }

  managedProviders(): ManagedConnectorProvider[] {
    return [...this.providers.values()].filter(isManagedConnectorProvider);
  }

  managed(id: string): ManagedConnectorProvider | undefined {
    const provider = this.providers.get(id);
    return provider && isManagedConnectorProvider(provider) ? provider : undefined;
  }

  /** Whether this connector can execute an organization-owned connection. Default: it cannot. */
  organizationSharing(connectorId: string): "supported" | "refused" {
    return (
      this.providers.get(connectorId)?.describe().capabilities.organizationSharing ?? "refused"
    );
  }

  /** Release run-scoped state of every provider that keeps it. */
  endRun(runId: string): void {
    for (const provider of this.providers.values()) provider.endRun?.(runId);
  }

  describe() {
    return {
      id: "connector-registry",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { discover: true, oauth: true, secretsBrokered: true },
    };
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const discovered: ConnectorTool[] = [];
    const used = new Set<string>();
    const providerTools = await Promise.all(
      [...this.providers].map(async ([connectorId, provider]) => {
        try {
          return [connectorId, await provider.discoverTools(context)] as const;
        } catch (error) {
          getLogger().error("connector discovery failed", sanitizeIntegrationError(error), {
            "connector.id": connectorId,
          });
          return [connectorId, []] as const;
        }
      }),
    );
    for (const [connectorId, tools] of providerTools) {
      for (const tool of tools) {
        let name = tool.name;
        if (used.has(name)) name = `${connectorId}.${name}`;
        let suffix = 2;
        while (used.has(name)) {
          name = `${connectorId}.${tool.name}.${suffix}`;
          suffix += 1;
        }
        used.add(name);
        discovered.push({
          ...tool,
          name,
          route: tool.route ?? { connectorId, toolName: tool.name },
          // A provider may author a precise manifest; one that does not still gets a conservative
          // server-authored one, so the run can gate it instead of refusing an advertised tool.
          manifest: tool.manifest ?? integrationToolManifest(connectorId, tool.name),
        });
      }
    }
    return discovered;
  }

  async *execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent> {
    const connectorId = call.route?.connectorId ?? this.defaultConnectorId;
    const provider = this.providers.get(connectorId);
    if (!provider) {
      yield { type: "error", message: `unknown connector ${connectorId}` };
      return;
    }
    const connectionId = call.route?.connectionId ?? call.connectionId;
    const tool = call.route?.toolName ?? call.tool;
    const connections = context.connectedConnections ?? [];
    if (
      connectionId &&
      !connections.some(
        (connection) => connection.id === connectionId && connection.connectorId === connectorId,
      )
    ) {
      yield { type: "error", message: "The selected connected account is unavailable." };
      return;
    }
    // An account may be restricted to some of its app's tools. A run using any account of this
    // connector must have one that offers this tool, and a named account must offer it itself.
    const offered = connections.filter((connection) => toolOffered(connection, tool));
    const account = connectionId
      ? connections.find((connection) => connection.id === connectionId)
      : undefined;
    if (
      (account && !toolOffered(account, tool)) ||
      (!connectionId &&
        connections.some((connection) => connection.connectorId === connectorId) &&
        !offered.some((connection) => connection.connectorId === connectorId))
    ) {
      yield { type: "error", message: "The connected account does not allow that tool." };
      return;
    }
    const scopedContext = connectionId
      ? {
          ...context,
          connectedConnections: offered.filter(
            (connection) =>
              connection.id === connectionId && connection.connectorId === connectorId,
          ),
          connectedProviders: undefined,
        }
      : connections.length > 0
        ? {
            ...context,
            connectedConnections: offered,
            connectedProviders: context.connectedProviders?.filter((externalId) =>
              offered.some((connection) => connection.externalId === externalId),
            ),
          }
        : context;
    yield* provider.execute({ ...call, connectionId, tool }, scopedContext);
  }

  async resolveCall(
    call: ConnectorCall,
    context: AdapterContext,
  ): Promise<{ call: ConnectorCall; tool: ConnectorTool } | undefined> {
    const connectorId = call.route?.connectorId;
    if (!connectorId) {
      for (const provider of this.providers.values()) {
        const resolved = await provider.resolveCall?.(call, context);
        if (resolved) return resolved;
      }
      return undefined;
    }
    const provider = this.providers.get(connectorId);
    return provider?.resolveCall?.({ ...call, tool: call.route?.toolName ?? call.tool }, context);
  }
}

/** Whether one connected account lets a run use this tool; an empty list allows every tool. */
function toolOffered(connection: ConnectedConnector, tool: string): boolean {
  return !connection.allowedTools?.length || connection.allowedTools.includes(tool);
}

function isManagedConnectorProvider(
  provider: ConnectorProvider,
): provider is ManagedConnectorProvider {
  const candidate = provider as Partial<ManagedConnectorProvider>;
  return (
    typeof candidate.catalog === "function" &&
    typeof candidate.begin === "function" &&
    typeof candidate.complete === "function" &&
    typeof candidate.connectionReady === "function" &&
    typeof candidate.listConnectedExternalIds === "function" &&
    typeof candidate.revoke === "function"
  );
}

export function createConnectorStack(
  primaryConnector: ComposioProvider | undefined,
  providers: ConnectorProvider[] = [],
) {
  return {
    primaryConnector,
    connector: new ConnectorRegistry([
      ...(primaryConnector ? [primaryConnector] : []),
      ...providers,
    ]),
  };
}
