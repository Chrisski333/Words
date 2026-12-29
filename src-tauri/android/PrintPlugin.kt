// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Printing on Android (printing/android.rs): the print document is loaded into a WebView that is
// not shown and handed to the PrintManager of the system. Its dialog prints, or saves the pages
// as a PDF file ("Save as PDF"). The command ends when the print job has been sent, cancelled or
// has failed.
//
// The file is copied into the generated Android project (src-tauri/gen/android, see README).

package com.autevico.bureau.words

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintJob
import android.print.PrintManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class PrintArgs {
    var html: String = ""
    var name: String = "Document"
    var widthMils: Int = 8268
    var heightMils: Int = 11693
}

@TauriPlugin
class PrintPlugin(private val activity: Activity) : Plugin(activity) {
    // the WebViews being printed (they must live until their job has ended)
    private val views = mutableSetOf<WebView>()

    @Command
    fun print(invoke: Invoke) {
        val args = invoke.parseArgs(PrintArgs::class.java)
        activity.runOnUiThread {
            val view = WebView(activity)
            views.add(view)
            view.settings.javaScriptEnabled = false
            view.settings.allowFileAccess = false
            var started = false
            view.webViewClient = object : WebViewClient() {
                // the print document is complete: nothing is loaded from elsewhere
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest) = true

                override fun onPageFinished(v: WebView, url: String) {
                    if (started) return
                    started = true
                    try {
                        val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                        val size = PrintAttributes.MediaSize("words", args.name, args.widthMils.coerceAtLeast(1000), args.heightMils.coerceAtLeast(1000))
                        val attributes = PrintAttributes.Builder()
                            .setMediaSize(size)
                            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                            .build()
                        val job = manager.print(args.name, v.createPrintDocumentAdapter(args.name), attributes)
                        watch(job, v, invoke, 0)
                    } catch (e: Exception) {
                        views.remove(v)
                        v.destroy()
                        invoke.reject(e.message ?: "print")
                    }
                }
            }
            view.loadDataWithBaseURL("https://wsprint.localhost/", args.html, "text/html", "utf-8", null)
        }
    }

    // Waits for the end of the print job (the dialog of the system is open until then).
    private fun watch(job: PrintJob, view: WebView, invoke: Invoke, ticks: Int) {
        val done = job.isQueued || job.isStarted || job.isCompleted || job.isCancelled || job.isFailed || job.isBlocked
        if (done || ticks > 2 * 60 * 30) {
            val result = JSObject()
            result.put("success", job.isQueued || job.isStarted || job.isCompleted || job.isBlocked)
            result.put("reason", if (job.isCancelled) "cancelled" else if (job.isFailed) "failed" else "")
            views.remove(view)
            view.destroy()
            invoke.resolve(result)
            return
        }
        Handler(Looper.getMainLooper()).postDelayed({ watch(job, view, invoke, ticks + 1) }, 500)
    }
}
