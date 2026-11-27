/** Turn the server's redacted argument lines into rows only when all the detail fits. */
export function approvalDetailRows(detail: string | undefined) {
  if (!detail) return null;
  const fields: { key: string; value: string }[] = [];
  for (const line of detail.split("\n")) {
    const field = /^([a-z][a-z0-9_]*)\s*:\s*(.+)$/i.exec(line);
    if (!field?.[1] || !field[2]) return null;
    fields.push({ key: field[1], value: field[2] });
  }
  return fields;
}

const fieldLabels = {
  repo: ["Repository", "仓库"],
  repository: ["Repository", "仓库"],
  branch: ["Branch", "分支"],
  action: ["Action", "动作"],
  operation: ["Operation", "操作"],
  file: ["File", "文件"],
  path: ["Path", "路径"],
  confirmation: ["Confirmation", "确认"],
} as const;

export function approvalDetailLabel(key: string, locale: string): string {
  const label = Object.hasOwn(fieldLabels, key)
    ? fieldLabels[key as keyof typeof fieldLabels]
    : undefined;
  return label?.[locale === "zh-CN" ? 1 : 0] ?? key;
}
