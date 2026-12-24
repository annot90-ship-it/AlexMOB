package com.annot90.alexmob

class ToolRegistry {
    private val tools = linkedMapOf<String, AssistantTool>()

    fun register(tool: AssistantTool) {
        tools[tool.id] = tool
    }

    fun find(toolId: String): AssistantTool? = tools[toolId]

    fun availableTools(): List<AssistantTool> = tools.values.toList()
}
