import type { AssistantTool } from './AssistantTool';

export class ToolRegistry {
  private readonly tools = new Map<string, AssistantTool>();

  register(tool: AssistantTool): void {
    this.tools.set(tool.id, tool);
  }

  find(toolId: string): AssistantTool | undefined {
    return this.tools.get(toolId);
  }

  availableTools(): AssistantTool[] {
    return Array.from(this.tools.values());
  }
}
