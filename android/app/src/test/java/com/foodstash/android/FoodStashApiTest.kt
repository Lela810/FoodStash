package com.foodstash.android

import java.io.IOException
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class FoodStashApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: FoodStashApi

    @Before fun setUp() {
        server = MockWebServer()
        server.start()
        api = FoodStashApi(server.url("/").toString().trimEnd('/'))
    }

    @After fun tearDown() = server.shutdown()

    @Test fun lookupAndInventoryUseServerContracts() {
        server.enqueue(MockResponse().setBody("""{"product":{"name":"Beans"}}"""))
        assertEquals("Beans", api.lookup("0123456789012")!!.getString("name"))
        assertEquals("/api/products/0123456789012", server.takeRequest().path)
        server.enqueue(MockResponse().setBody("""{"product":null}"""))
        assertNull(api.lookup("12345678"))
        server.takeRequest()
        server.enqueue(MockResponse().setBody("""{"items":[{"id":7,"name":"Beans","barcode":"12345678","expires_on":"2027-01-02","quantity":2,"location":"Pantry","notes":"","image_url":""}]}"""))
        val item = api.items().single()
        assertEquals(7L, item.id)
        assertEquals(2, item.quantity)
        assertEquals("/api/items", server.takeRequest().path)
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        api.save(item.copy(quantity = 3))
        val edit = server.takeRequest()
        assertEquals("PATCH", edit.method)
        assertEquals("/api/items/7", edit.path)
        val payload = JSONObject(edit.body.readUtf8())
        assertEquals(3, payload.getInt("quantity"))
        assertEquals("2027-01-02", payload.getString("expires_on"))
        assertEquals("Pantry", payload.getString("location"))
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"item":{}}"""))
        api.save(item.copy(id = 0))
        val add = server.takeRequest()
        assertEquals("POST", add.method)
        assertEquals("/api/items", add.path)
    }

    @Test fun healthWorksOverHttp() {
        server.enqueue(MockResponse().setBody("""{"status":"ok","version":"1.0"}"""))

        assertEquals("1.0", api.health())
        assertEquals("/api/health", server.takeRequest().path)
    }

    @Test fun consumeAndDeleteSendJsonBodiesAndSurfaceErrors() {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        api.consume(7)
        val consume = server.takeRequest()
        assertEquals("POST", consume.method)
        assertEquals("/api/items/7/consume", consume.path)
        assertEquals("{}", consume.body.readUtf8())
        assertTrue(consume.getHeader("Content-Type")!!.startsWith("application/json"))
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Batch no longer exists."}"""))
        try {
            api.delete(7)
            fail("Expected server error")
        } catch (e: IOException) {
            assertEquals("Batch no longer exists.", e.message)
        }
        val delete = server.takeRequest()
        assertEquals("DELETE", delete.method)
        assertEquals("{}", delete.body.readUtf8())
    }
}
