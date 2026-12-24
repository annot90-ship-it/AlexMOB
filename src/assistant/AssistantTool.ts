export interface AssistantTool {
  readonly id: string;
  readonly description: string;

  execute(input: string): string;
}
