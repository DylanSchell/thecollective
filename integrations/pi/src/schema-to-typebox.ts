import { Type, type TSchema } from "typebox";

/** Minimal JSON Schema -> TypeBox converter for the Collective's tool schemas. */
export function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined): TSchema {
  if (!schema) return Type.Object({});
  const s = schema as { type?: string; properties?: Record<string, any>; required?: string[] };
  if (s.type === "object" || s.properties) {
    const props: Record<string, TSchema> = {};
    const required = new Set<string>(s.required ?? []);
    for (const [key, value] of Object.entries(s.properties ?? {})) {
      let t = scalarToTypebox(value as Record<string, unknown>);
      if (!required.has(key)) t = Type.Optional(t);
      props[key] = t;
    }
    return Type.Object(props);
  }
  return scalarToTypebox(schema as Record<string, unknown>);
}

function scalarToTypebox(s: Record<string, unknown>): TSchema {
  const type = s.type as string | undefined;
  const desc = typeof s.description === "string" ? { description: s.description } : {};
  switch (type) {
    case "string": {
      const enums = s.enum;
      if (Array.isArray(enums) && enums.length) {
        // Keep the description on the enum union so the model sees it.
        return Type.Union((enums as string[]).map((e) => Type.Literal(e)), desc);
      }
      return Type.String(desc);
    }
    case "number": return Type.Number(desc);
    case "integer": return Type.Integer(desc);
    case "boolean": return Type.Boolean(desc);
    case "array":
      return Type.Array(scalarToTypebox((s.items as Record<string, unknown>) ?? {}), desc);
    default: return Type.Any();
  }
}
