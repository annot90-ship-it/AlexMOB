package com.annot90.alexmob

class AssistantEngine(
    private val toolRegistry: ToolRegistry
) {
    var state: AssistantState = AssistantState.IDLE
        private set

    fun invokeTool(toolId: String, input: String): String? {
        val tool = toolRegistry.find(toolId) ?: return null

        state = AssistantState.PROCESSING
        return try {
            tool.execute(input)
        } finally {
            state = AssistantState.IDLE
        }
    }
}
