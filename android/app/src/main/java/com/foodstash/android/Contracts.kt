package com.foodstash.android

import java.net.URI

object Contracts {
    fun serverUrl(input: String): String {
        val uri = try { URI(input.trim()) } catch (_: Exception) {
            throw IllegalArgumentException("Enter a valid server URL.")
        }
        require(uri.scheme == "http" || uri.scheme == "https") { "Use an http:// or https:// server URL." }
        require(!uri.host.isNullOrBlank() && uri.userInfo == null && uri.query == null &&
            uri.fragment == null && (uri.path.isNullOrEmpty() || uri.path == "/") &&
            (uri.port == -1 || uri.port in 1..65535)) {
            "Enter a server origin only, without credentials, path, query or fragment."
        }
        return uri.toASCIIString().trimEnd('/')
    }

    fun lookupBarcode(value: String): Boolean =
        value.matches(Regex("(?:[0-9]{8}|[0-9]{12,14})"))
}
