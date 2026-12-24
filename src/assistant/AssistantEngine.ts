import { AssistantState } from './AssistantState';
import { ToolRegistry } from './ToolRegistry';

export class AssistantEngine {
  private readonly toolRegistry: ToolRegistry;
  private _state: AssistantState = AssistantState.IDLE;

  constructor(toolRegistry: ToolRegistry) {
    this.toolRegistry = toolRegistry;
  }

  get state(): AssistantState {
    return this._state;
  }

  invokeTool(toolId: string, input: string): string | null {
    const tool = this.toolRegistry.find(toolId);
    if (!tool) {
      return null;
    }

    this._state = AssistantState.PROCESSING;
    try {
      return tool.execute(input);
    } finally {
      this._state = AssistantState.IDLE;
    }
  }
}
