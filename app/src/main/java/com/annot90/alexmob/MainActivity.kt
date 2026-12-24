package com.annot90.alexmob

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val status = TextView(this).apply {
            text = "Алекс готов к настройке"
            textSize = 20f
            setPadding(32, 32, 32, 32)
        }
        setContentView(status)
    }
}
