export type ToolContent =
  | { type: 'inputText'; text: string }
  | { type: 'inputImage'; imageUrl: string };

export type ToolResult = { contentItems: ToolContent[]; success: boolean; savedImagePath?: string };

export type FunctionTool = {
  name: string;
  description: string;
  /** Use the matching knowledge file when a project registers a legacy schema. */
  descriptionFile?: 'description.v1.md';
  inputSchema: Record<string, unknown>;
  execute(argumentsValue: unknown, signal: AbortSignal,
    context?: { root: string; directory: string; outputDirectory: string; workspace: string }): Promise<ToolResult>;
};

export function textResult(value: unknown): ToolResult {
  return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
}
