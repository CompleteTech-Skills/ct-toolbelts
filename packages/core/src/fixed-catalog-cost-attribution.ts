/** Character based context breakdown for a serialized fixed tool catalog. */
export type FixedCatalogToolCost = {
  name: string;
  characters: number;
  descriptions: number;
  inputSchemas: number;
  annotations: number;
  names: number;
  remaining: number;
};

export type FixedCatalogCostAttribution = {
  tools: FixedCatalogToolCost[];
  toolCharacters: number;
  instructions: number;
  wrapperCharacters: number;
  totalCharacters: number;
  estimatedTokens: number;
};

const characterCount = (value: string): number => Array.from(value).length;

const serializedCharacterCount = (value: unknown): number => {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? 0 : characterCount(serialized);
};

/**
 * Attribute the serialized tool definitions by field and reconcile them with
 * the complete tools/instructions envelope. Counts are Unicode code points;
 * estimated tokens use the shared one per four characters rule, rounded once.
 */
export function fixedCatalogCostAttribution(
  definitions: readonly object[],
  instructions: string,
): FixedCatalogCostAttribution {
  const tools = definitions.map((definition, index): FixedCatalogToolCost => {
    const record = definition as Record<string, unknown>;
    if (typeof record.name !== "string")
      throw new TypeError(`tool definition ${index} must have a string name`);

    const characters = serializedCharacterCount(record);
    const descriptions = serializedCharacterCount(record.description);
    const inputSchemas = serializedCharacterCount(record.inputSchema);
    const annotations = serializedCharacterCount(record.annotations);
    const names = serializedCharacterCount(record.name);
    return {
      name: record.name,
      characters,
      descriptions,
      inputSchemas,
      annotations,
      names,
      remaining: characters - descriptions - inputSchemas - annotations - names,
    };
  });
  const toolCharacters = tools.reduce((sum, tool) => sum + tool.characters, 0);
  const instructionCharacters = characterCount(instructions);
  const totalCharacters = serializedCharacterCount({
    tools: definitions,
    instructions,
  });
  const wrapperCharacters =
    totalCharacters - toolCharacters - instructionCharacters;

  return {
    tools,
    toolCharacters,
    instructions: instructionCharacters,
    wrapperCharacters,
    totalCharacters,
    estimatedTokens: Math.ceil(totalCharacters / 4),
  };
}
