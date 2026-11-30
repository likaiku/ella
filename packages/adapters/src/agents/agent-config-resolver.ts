import type {
  AgentDependency,
  CompileIssue,
  CompileIssueCategory,
  DependencyResolveContext,
  DependencyResolveResult,
  ResolvedDependency,
} from "@ella/contracts";

export interface AgentDependencyReadResult {
  dependency: ResolvedDependency;
  issues: CompileIssue[];
}

export interface AgentDependencyReader {
  read(
    context: DependencyResolveContext,
    dependency: AgentDependency,
  ): Promise<AgentDependencyReadResult>;
}

const categories: Record<AgentDependency["type"], CompileIssueCategory> = {
  MODEL: "MODEL",
  BUILTIN_TOOL: "TOOL",
  SKILL: "SKILL",
  MCP_SERVER: "MCP",
  COMPUTER: "COMPUTER",
  VOICE: "COMPATIBILITY",
  MEMORY: "MEMORY",
};

const digest = (value: unknown) => (typeof value === "string" ? value : undefined);

export async function resolveAgentDependencies(
  context: DependencyResolveContext,
  dependencies: readonly AgentDependency[],
  reader: AgentDependencyReader,
): Promise<DependencyResolveResult> {
  const resolved: ResolvedDependency[] = [];
  const unresolved: ResolvedDependency[] = [];
  const report: CompileIssue[] = [];
  for (const dependency of dependencies) {
    const result = await reader.read(context, dependency);
    const category = categories[dependency.type];
    if (
      result.dependency.dependencyId !== dependency.id ||
      result.dependency.type !== dependency.type ||
      result.dependency.resourceId !== dependency.resourceId
    ) {
      unresolved.push({
        dependencyId: dependency.id,
        type: dependency.type,
        resourceId: dependency.resourceId,
        status: "INCOMPATIBLE",
      });
      report.push(issue("DEPENDENCY_IDENTITY_MISMATCH", "ERROR", category, dependency));
      continue;
    }
    report.push(...result.issues);
    const entry = result.dependency;
    if (entry.status !== "RESOLVED") {
      delete entry.metadata;
      unresolved.push(entry);
      if (!result.issues.some(({ severity }) => severity === "ERROR" || severity === "CRITICAL")) {
        report.push(
          issue(
            `DEPENDENCY_${entry.status}`,
            dependency.required ? "ERROR" : "WARNING",
            category,
            dependency,
          ),
        );
      }
      continue;
    }
    const expectedDigest = digest(dependency.config?.expectedDigest);
    if (expectedDigest && entry.resourceDigest !== expectedDigest) {
      const mismatch: ResolvedDependency = {
        dependencyId: entry.dependencyId,
        type: entry.type,
        resourceId: entry.resourceId,
        status: "REVOKED",
      };
      unresolved.push(mismatch);
      report.push({
        ...issue(
          "DEPENDENCY_DIGEST_MISMATCH",
          dependency.required ? "ERROR" : "WARNING",
          category,
          dependency,
        ),
        message: "The pinned resource digest no longer matches the configuration",
      });
      continue;
    }
    resolved.push(entry);
  }
  return { resolved, unresolved, report };
}

function issue(
  code: string,
  severity: "ERROR" | "WARNING",
  category: CompileIssueCategory,
  dependency: AgentDependency,
): CompileIssue {
  return {
    code,
    severity,
    category,
    message: `${dependency.type} dependency is unavailable`,
    path: `capabilities.${dependency.type.toLowerCase()}.${dependency.id}`,
    resourceId: dependency.resourceId,
    autoFixable: false,
  };
}
