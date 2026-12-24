package com.annot90.alexmob

interface AssistantTool {
    val id: String
    val description: String

    fun execute(input: String): String
}
