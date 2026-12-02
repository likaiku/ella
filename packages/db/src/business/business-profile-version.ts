import type { BusinessProfileV1 } from "@ella/contracts";
import { BusinessProfileV1Schema } from "@ella/contracts";
import { readJsonColumn } from "../database/json-column.js";

export function readStoredBusinessProfileVersionProfile(
  value: unknown,
  row: { id: string },
): BusinessProfileV1 {
  return readJsonColumn(
    BusinessProfileV1Schema,
    value,
    { table: "business_profile_versions", column: "profile", id: row.id },
    "reject",
  );
}
