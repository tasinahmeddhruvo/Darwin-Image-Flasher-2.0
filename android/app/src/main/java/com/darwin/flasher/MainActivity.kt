package com.darwin.flasher

import android.os.Bundle
import com.darwin.flasher.plugin.DarwinFastbootPlugin
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(DarwinFastbootPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
