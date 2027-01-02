export type ToolContent =
  | { type: 'inputText'; text: string }
  | { type: 'inputImage'; imageUrl: string };

export type ToolResult = { contentItems: ToolContent[]; success: boolean; savedImagePath?: string };

export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type FunctionTool = ToolSpec & {
  execute(argumentsValue: unknown, signal: AbortSignal,
    context?: { root: string; directory: string; outputDirectory: string; workspace: string }): Promise<ToolResult>;
};

export function toolSpec({ name, description, inputSchema }: FunctionTool): ToolSpec {
  return { name, description, inputSchema };
}

export function toolsByName(tools: readonly FunctionTool[]) {
  return new Map(tools.map(tool => [tool.name, tool]));
}

export function textResult(value: unknown): ToolResult {
  return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
}
