package com.foodstash.android

import org.junit.Assert.*
import org.junit.Test

class ContractsTest {
    @Test fun serverOriginIsValidatedAndNormalized() {
        assertEquals("http://192.168.1.5:8080", Contracts.serverUrl(" http://192.168.1.5:8080/ "))
        assertEquals("https://example.com", Contracts.serverUrl("https://example.com"))
        for (invalid in listOf("localhost:8080", "ftp://example.com", "http://u:p@example.com",
                "https://example.com/api", "https://example.com/?token=x", "http://example.com:99999")) {
            try {
                Contracts.serverUrl(invalid)
                fail("Accepted $invalid")
            } catch (_: IllegalArgumentException) { }
        }
    }
    @Test fun barcodeMatchesServerLookupContract() {
        for (code in listOf("12345678", "012345678901", "0123456789012", "01234567890123"))
            assertTrue(code, Contracts.lookupBarcode(code))
        for (code in listOf("", "1234567", "123456789", "123456789012345", "1234567a"))
            assertFalse(code, Contracts.lookupBarcode(code))
    }
}
