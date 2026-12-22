package com.foodstash.android

import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

data class Item(
    val id: Long, val name: String, val barcode: String, val expiresOn: String,
    val quantity: Int, val location: String, val notes: String, val imageUrl: String
) {
    fun body(): JSONObject = JSONObject()
        .put("name", name).put("barcode", barcode).put("expires_on", expiresOn)
        .put("quantity", quantity).put("location", location).put("notes", notes)
        .put("image_url", imageUrl)

    companion object {
        fun from(json: JSONObject) = Item(
            json.getLong("id"), json.getString("name"), json.getString("barcode"),
            json.getString("expires_on"), json.getInt("quantity"), json.getString("location"),
            json.getString("notes"), json.optString("image_url", "")
        )
    }
}

class FoodStashApi(private val base: String) {
    private val client = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false).build()

    private fun request(path: String, method: String = "GET", data: JSONObject? = null): JSONObject {
        val body = data?.toString()?.toRequestBody("application/json; charset=utf-8".toMediaType())
        val request = Request.Builder().url(base + path).header("Accept", "application/json")
            .method(method, body).build()
        client.newCall(request).execute().use { response ->
            val status = response.code
            val text = response.body?.string() ?: ""
            val json = try { JSONObject(text) } catch (_: org.json.JSONException) {
                throw IOException("Server returned an invalid response (HTTP $status).")
            }
            if (status !in 200..299) throw IOException(json.optString("error", "Server error (HTTP $status)."))
            return json
        }
    }

    fun health(): String {
        val data = request("/api/health")
        if (data.optString("status") != "ok") throw IOException("This is not a healthy FoodStash server.")
        return data.optString("version", "")
    }
    fun items(): List<Item> {
        val data = request("/api/items").getJSONArray("items")
        return (0 until data.length()).map { Item.from(data.getJSONObject(it)) }
    }
    fun lookup(barcode: String): JSONObject? {
        require(Contracts.lookupBarcode(barcode)) { "Lookup supports 8, 12, 13 or 14 digit food barcodes." }
        val response = request("/api/products/$barcode")
        return if (response.isNull("product")) null else response.getJSONObject("product")
    }
    fun save(item: Item) {
        if (item.id == 0L) request("/api/items", "POST", item.body())
        else request("/api/items/${item.id}", "PATCH", item.body())
    }
    fun consume(id: Long) { request("/api/items/$id/consume", "POST", JSONObject()) }
    fun delete(id: Long) { request("/api/items/$id", "DELETE", JSONObject()) }
}
