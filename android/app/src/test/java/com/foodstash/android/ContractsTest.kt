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

    @Test fun inventoryMatchingUsesOnlyNonemptyExactBarcodes() {
        fun item(id: Long, name: String, barcode: String) =
            Item(id, name, barcode, "2027-01-01", 1, "", "", "")
        val items = listOf(item(1, "Beans Brand", "0123456789012"),
            item(2, "Brand - Beans", "0123456789012"),
            item(3, "Beans Brand", "12345678"), item(4, "Beans Brand", ""))
        assertEquals(listOf(1L, 2L), Contracts.matchingBarcode(items, "0123456789012").map { it.id })
        assertEquals(listOf(3L), Contracts.matchingBarcode(items, "12345678").map { it.id })
        assertTrue(Contracts.matchingBarcode(items, "").isEmpty())
    }

    @Test fun imageUrlsMustBeWebUrlsWithoutCredentials() {
        assertTrue(Contracts.imageUrl("https://images.example.com/product.jpg"))
        assertTrue(Contracts.imageUrl("http://images.example.com/product.jpg"))
        for (invalid in listOf("", "file:///etc/passwd", "https://user:pass@example.com/image", "not a url")) {
            assertFalse(invalid, Contracts.imageUrl(invalid))
        }
    }
}
