package com.foodstash.android

import android.Manifest
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.InputType
import android.util.LruCache
import android.view.ViewGroup
import android.widget.Button
import android.widget.ArrayAdapter
import android.widget.AutoCompleteTextView
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.app.AlertDialog
import android.app.DatePickerDialog
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.OkHttpClient
import okhttp3.Request

class MainActivity : ComponentActivity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val cameraWorker = Executors.newSingleThreadExecutor()
    private val imageWorker = Executors.newFixedThreadPool(2)
    private val imageClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
    private val imageCache = object : LruCache<String, Bitmap>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    private val imageRequests = mutableMapOf<String, MutableList<(Bitmap?) -> Unit>>()
    private var provider: ProcessCameraProvider? = null
    private var scanner: BarcodeScanner? = null
    private var scanActive = false
    private var scanGeneration = 0
    private var busy = false
    private var base = ""
    private var items: List<Item> = emptyList()
    private var inventoryLoaded = false
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private val scanBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { stopScanner(); showInventory() }
    }
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) showScanner() else toast("Camera permission denied. You can enter a barcode manually.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val appearance = getPreferences(MODE_PRIVATE).getString("appearance", "system")
        val systemDark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        dark = appearance == "dark" || (appearance != "light" && systemDark)
        setTheme(if (dark) R.style.Theme_FoodStash_Dark else R.style.Theme_FoodStash)
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, scanBack)
        base = getPreferences(MODE_PRIVATE).getString("server", "") ?: ""
        if (base.isEmpty()) showSetup() else showInventoryAndRefresh()
    }

    override fun onDestroy() {
        stopScanner()
        worker.shutdown()
        cameraWorker.shutdown()
        imageWorker.shutdown()
        super.onDestroy()
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private var dark = false
    private val green get() = if (dark) Color.rgb(160, 218, 183) else Color.rgb(22, 91, 70)
    private val ink get() = if (dark) Color.rgb(232, 241, 233) else Color.rgb(35, 60, 50)
    private val muted get() = if (dark) Color.rgb(185, 202, 189) else Color.rgb(79, 102, 85)
    private val canvas get() = if (dark) Color.rgb(20, 32, 27) else Color.rgb(247, 248, 244)
    private val surface get() = if (dark) Color.rgb(38, 54, 45) else Color.WHITE
    private val line get() = if (dark) Color.rgb(77, 97, 82) else Color.rgb(220, 229, 218)

    private fun rounded(color: Int, radius: Int = 14, stroke: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(16), dp(20), dp(16))
    }
    private fun screen(title: String): LinearLayout {
        root = column().apply {
            setBackgroundColor(canvas)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(dp(20) + insets.left, dp(16) + insets.top,
                dp(20) + insets.right, dp(16) + insets.bottom)
            windowInsets
        }
        setContentView(root)
        root.addView(TextView(this).apply {
            text = "FOODSTASH  /  YOUR PANTRY"
            textSize = 11f
            letterSpacing = 0.1f
            setTextColor(green)
            setTypeface(null, Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = title
            textSize = 30f
            setTextColor(ink)
            typeface = Typeface.create("serif", Typeface.NORMAL)
            setPadding(0, dp(8), 0, dp(4))
        })
        return root
    }
    private fun label(text: String, size: Float = 16f) = TextView(this).apply {
        this.text = text
        textSize = size
        setTextColor(muted)
        setLineSpacing(dp(2).toFloat(), 1f)
        setPadding(0, dp(6), 0, dp(6))
    }
    private fun button(text: String, primary: Boolean = false, action: () -> Unit) = Button(this).apply {
        this.text = text
        setAllCaps(false)
        textSize = 14f
        setTypeface(null, Typeface.BOLD)
        setTextColor(if (primary && !dark) Color.WHITE else if (primary) canvas else green)
        minHeight = dp(48)
        minimumHeight = dp(48)
        setPadding(dp(12), 0, dp(12), 0)
        background = RippleDrawable(
            ColorStateList.valueOf(if (primary) Color.rgb(90, 150, 124) else line),
            rounded(if (primary) green else surface, 10, if (primary) null else line), null
        )
        setOnClickListener { if (busy) toast("Please wait for the current request.") else action() }
    }
    private fun input(hintText: String, value: String = "", numeric: Boolean = false) = EditText(this).apply {
        hint = hintText; setText(value); setSingleLine(true)
        if (numeric) inputType = InputType.TYPE_CLASS_NUMBER
        textSize = 16f
        setTextColor(ink)
        setHintTextColor(muted)
        minHeight = dp(52)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        background = rounded(surface, 10, line)
    }
    private fun space(height: Int) = android.view.View(this).apply {
        layoutParams = LinearLayout.LayoutParams(1, dp(height))
    }
    private fun card() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(14), dp(16), dp(14))
        background = rounded(surface, 16, line)
    }
    private fun rowButton(row: LinearLayout, text: String, primary: Boolean = false, action: () -> Unit) {
        val params = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        if (row.childCount > 0) params.marginStart = dp(8)
        row.addView(button(text, primary, action), params)
    }
    private fun productImage(url: String): LinearLayout {
        val container = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val fallback = label(if (Contracts.imageUrl(url)) "Loading product image..." else "No product image", 13f)
        container.addView(fallback)
        if (!Contracts.imageUrl(url)) return container
        fun display(bitmap: Bitmap?) {
            if (bitmap == null) fallback.text = "Product image unavailable"
            else {
                container.removeView(fallback)
                container.addView(ImageView(this).apply {
                    setImageBitmap(bitmap)
                    scaleType = ImageView.ScaleType.FIT_CENTER
                    contentDescription = "Product image"
                }, LinearLayout.LayoutParams(dp(120), dp(120)))
                container.addView(label("Open Food Facts images: contributors, CC BY-SA", 12f))
            }
        }
        imageCache.get(url)?.let { display(it); return container }
        val pending = imageRequests[url]
        if (pending != null) {
            pending.add(::display)
            return container
        }
        imageRequests[url] = mutableListOf(::display)
        imageWorker.execute {
            val bitmap = try {
                imageClient.newCall(Request.Builder().url(url).build()).execute().use { response ->
                    if (!response.isSuccessful) throw IOException("Image request failed")
                    val body = response.body ?: throw IOException("Empty image")
                    if (body.contentLength() > 5_000_000) throw IOException("Image too large")
                    val bytes = ByteArrayOutputStream()
                    body.byteStream().use { stream ->
                        val buffer = ByteArray(8192)
                        while (true) {
                            val count = stream.read(buffer)
                            if (count < 0) break
                            if (bytes.size() + count > 5_000_000) throw IOException("Image too large")
                            bytes.write(buffer, 0, count)
                        }
                    }
                    val data = bytes.toByteArray()
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
                    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IOException("Invalid image")
                    val options = BitmapFactory.Options().apply { inSampleSize = 1 }
                    while (bounds.outWidth / options.inSampleSize > 512 || bounds.outHeight / options.inSampleSize > 512)
                        options.inSampleSize *= 2
                    BitmapFactory.decodeByteArray(data, 0, data.size, options) ?: throw IOException("Invalid image")
                }
            } catch (_: IOException) { null } catch (_: IllegalArgumentException) { null }
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    if (bitmap != null) imageCache.put(url, bitmap)
                    imageRequests.remove(url)?.forEach { it(bitmap) }
                }
            }
        }
        return container
    }
    private fun <T> request(mutation: Boolean = false, action: () -> T, done: (T) -> Unit) {
        if (busy) { toast("Please wait for the current request."); return }
        busy = true
        if (::status.isInitialized) status.text = "Connecting..."
        worker.execute {
            try {
                val value = action()
                runOnUiThread {
                    busy = false
                    if (!isFinishing && !isDestroyed) done(value)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    busy = false
                    if (!isFinishing && !isDestroyed) {
                        val detail = e.localizedMessage ?: e.javaClass.simpleName
                        val message = if (mutation) "$detail\nThe change may have succeeded. Refresh before retrying." else detail
                        if (::status.isInitialized) status.text = message
                        AlertDialog.Builder(this).setTitle("FoodStash request failed")
                            .setMessage(message).setPositiveButton("OK", null).show()
                    }
                }
            }
        }
    }

    private fun showSetup() {
        stopScanner()
        val layout = screen("Connect to FoodStash")
        val scroll = ScrollView(this).apply { isFillViewport = true }
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(content)
        layout.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        content.addView(label("Your pantry, wherever you are.", 18f))
        content.addView(space(12))
        val panel = card()
        content.addView(panel)
        val address = input("http://192.168.1.10:8080", base).apply {
            id = android.view.View.generateViewId()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        panel.addView(label("SERVER ADDRESS", 12f).apply {
            setTypeface(null, Typeface.BOLD); setTextColor(green); labelFor = address.id
        })
        panel.addView(label("Enter the server origin, including its port. Use HTTPS on untrusted networks.", 14f))
        panel.addView(address)
        panel.addView(label("HTTP is unencrypted. FoodStash has no built-in authentication; do not expose it directly to the Internet.", 14f))
        status = label("")
        status.accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE
        panel.addView(status)
        panel.addView(button("Connect", true) {
            val url = try { Contracts.serverUrl(address.text.toString()) } catch (e: IllegalArgumentException) {
                status.text = e.message; return@button
            }
            fun connect() {
                request(action = { FoodStashApi(url).health() }) { version ->
                    if (base != url) { items = emptyList(); inventoryLoaded = false }
                    base = url
                    getPreferences(MODE_PRIVATE).edit().putString("server", base).apply()
                    showInventoryAndRefresh()
                    toast("Connected to FoodStash $version")
                }
            }
            if (url.startsWith("http://")) {
                AlertDialog.Builder(this).setTitle("Unencrypted connection")
                    .setMessage("Others on the network may read or change your inventory and see scanned barcodes. Continue only on a trusted network.")
                    .setNegativeButton("Cancel", null).setPositiveButton("Continue") { _, _ -> connect() }.show()
            } else connect()
        })
        if (base.isNotEmpty()) {
            content.addView(space(8))
            content.addView(button("Back to pantry") { showInventory() })
        }
    }

    private fun showInventoryAndRefresh() {
        showInventory()
        refresh()
    }
    private fun refresh() {
        request(action = { FoodStashApi(base).items() }) {
            items = it
            inventoryLoaded = true
            showInventory()
            status.text = "Connected to $base"
        }
    }
    private fun showInventory() {
        val layout = screen("Your pantry")
        val scroll = ScrollView(this).apply { isFillViewport = true }
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(list)
        layout.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        list.addView(label("Keep track of what you have, one batch at a time.", 15f))
        status = label("Server: $base", 13f).apply {
            accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        list.addView(status)
        list.addView(space(8))
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        rowButton(actions, "Scan barcode", true) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) showScanner()
            else permission.launch(Manifest.permission.CAMERA)
        }
        rowButton(actions, "Add batch") { editItem(null) }
        list.addView(actions)
        list.addView(space(8))
        val secondaryActions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        rowButton(secondaryActions, "Refresh") { refresh() }
        rowButton(secondaryActions, "Settings") { showSettings() }
        list.addView(secondaryActions)
        list.addView(space(20))
        list.addView(label("INVENTORY", 12f).apply { setTextColor(green); setTypeface(null, Typeface.BOLD); letterSpacing = 0.08f })
        if (items.isEmpty()) {
            val empty = card()
            empty.addView(label(if (inventoryLoaded) "Your pantry is empty" else "Your pantry is ready", 20f).apply {
                setTextColor(ink); typeface = Typeface.create("serif", Typeface.NORMAL)
            })
            empty.addView(label(if (inventoryLoaded) "Scan a barcode or add a batch to get started."
                else "Refresh to load your inventory, or add a batch.", 14f))
            list.addView(empty)
        }
        items.forEach { item ->
            val itemCard = card()
            list.addView(itemCard)
            list.addView(space(10))
            itemCard.addView(label(item.name, 19f).apply { setTextColor(ink); setTypeface(null, Typeface.BOLD) })
            itemCard.addView(productImage(item.imageUrl))
            itemCard.addView(label("Expires ${item.expiresOn}  ·  Quantity ${item.quantity}" +
                if (item.location.isNotBlank()) "  ·  ${item.location}" else "", 14f))
            itemCard.addView(space(8))
            val row = LinearLayout(this)
            rowButton(row, "Remove 1", true) {
                request(mutation = true, action = { FoodStashApi(base).consume(item.id) }) {
                    status.text = "Removed one item."
                    refresh()
                }
            }
            row.getChildAt(0).contentDescription = "Remove one ${item.name}"
            rowButton(row, "Edit") { editItem(item) }
            row.getChildAt(1).contentDescription = "Edit ${item.name}"
            itemCard.addView(row)
            itemCard.addView(space(8))
            itemCard.addView(button("Delete batch") {
                AlertDialog.Builder(this).setTitle("Delete batch?")
                    .setMessage("Delete all ${item.quantity} of ${item.name}, expiring ${item.expiresOn}?")
                    .setNegativeButton("Cancel", null).setPositiveButton("Delete") { _, _ ->
                        request(mutation = true, action = { FoodStashApi(base).delete(item.id) }) { refresh() }
                    }.show()
            }.apply { contentDescription = "Delete batch of ${item.name}" })
        }
    }

    private fun showSettings() {
        val layout = screen("Settings")
        val scroll = ScrollView(this).apply { isFillViewport = true }
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(content)
        layout.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        content.addView(label("Server", 19f).apply { setTextColor(ink) })
        content.addView(label(base, 14f))
        content.addView(button("Change server") { showSetup() })
        content.addView(space(16))
        content.addView(label("Appearance", 19f).apply { setTextColor(ink) })
        val values = arrayOf("system", "light", "dark")
        val names = arrayOf("System", "Light", "Dark")
        val selected = values.indexOf(getPreferences(MODE_PRIVATE).getString("appearance", "system")).coerceAtLeast(0)
        content.addView(button("Appearance: ${names[selected]}") {
            AlertDialog.Builder(this).setTitle("Appearance")
                .setSingleChoiceItems(names, selected) { dialog, which ->
                    getPreferences(MODE_PRIVATE).edit().putString("appearance", values[which]).apply()
                    dialog.dismiss()
                    recreate()
                }.setNegativeButton("Cancel", null).show()
        })
        content.addView(space(16))
        content.addView(label("HTTPS certificates and hostnames are always verified. HTTP is unencrypted.", 14f))
        content.addView(button("Back to pantry") { showInventory() })
    }

    private fun editItem(existing: Item?, scanned: String = "", seed: Item? = null) {
        val form = column()
        val initial = existing ?: seed
        val name = AutoCompleteTextView(this).apply {
            hint = "Product name"
            setText(initial?.name ?: "")
            setSingleLine(true)
            textSize = 16f
            setTextColor(ink)
            setHintTextColor(muted)
            minHeight = dp(52)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = rounded(surface, 10, line)
            threshold = 1
        }
        val barcode = input("Barcode (optional)", initial?.barcode ?: scanned, true)
        val date = input("Expiry date (YYYY-MM-DD)", existing?.expiresOn ?: "").apply {
            isFocusable = false
            setOnClickListener {
                val calendar = Calendar.getInstance()
                val parts = text.toString().split("-").mapNotNull { it.toIntOrNull() }
                if (parts.size == 3) calendar.set(parts[0], parts[1] - 1, parts[2])
                DatePickerDialog(this@MainActivity, { _, y, m, d ->
                    setText(String.format(Locale.US, "%04d-%02d-%02d", y, m + 1, d))
                }, calendar.get(Calendar.YEAR), calendar.get(Calendar.MONTH), calendar.get(Calendar.DAY_OF_MONTH)).show()
            }
        }
        val quantity = input("Quantity", existing?.quantity?.toString() ?: "1", true)
        val location = input("Location (optional)", existing?.location ?: "")
        val notes = input("Notes (optional)", existing?.notes ?: "")
        var imageUrl = initial?.imageUrl ?: ""
        var imageBarcode = initial?.barcode ?: ""
        val suggestions = items.distinctBy { it.name to it.barcode }
        val suggestionLabels = suggestions.map { "${it.name} (${it.barcode.ifBlank { "no barcode" }})" }
        name.setAdapter(ArrayAdapter(this, android.R.layout.simple_dropdown_item_1line, suggestionLabels))
        val lookupStatus = label("").apply {
            accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val imageContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        fun updateImage() {
            imageContainer.removeAllViews()
            imageContainer.addView(productImage(imageUrl))
        }
        updateImage()
        name.setOnItemClickListener { parent, _, position, _ ->
            val selected = suggestions[suggestionLabels.indexOf(parent.getItemAtPosition(position).toString())]
            name.setText(selected.name, false)
            barcode.setText(selected.barcode)
            imageUrl = selected.imageUrl
            imageBarcode = selected.barcode
            updateImage()
        }
        fun field(title: String, view: EditText) {
            view.id = android.view.View.generateViewId()
            form.addView(label(title, 13f).apply {
                setTextColor(ink); setTypeface(null, Typeface.BOLD); labelFor = view.id
            })
            form.addView(view)
            form.addView(space(6))
        }
        field("Product name", name)
        field("Barcode (optional)", barcode)
        val lookupButton = button("Look up barcode") {
            val code = barcode.text.toString().trim()
            if (!Contracts.lookupBarcode(code)) {
                lookupStatus.text = "Lookup supports 8, 12, 13 or 14 digit food barcodes."
                return@button
            }
            lookupStatus.text = "Looking up product..."
            request(action = { FoodStashApi(base).lookup(code) }) { product ->
                if (barcode.text.toString().trim() != code) {
                    lookupStatus.text = "Barcode changed; look it up again."
                } else if (product == null) {
                    imageUrl = ""; imageBarcode = ""
                    updateImage()
                    lookupStatus.text = "Product not found. Enter its details manually."
                } else {
                    name.setText(product.getString("name"))
                    imageUrl = product.optString("image_url", "")
                    imageBarcode = code
                    updateImage()
                    lookupStatus.text = listOf(product.optString("brand"), product.optString("size"))
                        .filter { it.isNotBlank() }.joinToString(" · ").ifEmpty { "Product found." }
                }
            }
        }
        form.addView(lookupButton)
        form.addView(lookupStatus)
        form.addView(imageContainer)
        field("Expiry date", date)
        field("Quantity", quantity)
        field("Location (optional)", location)
        field("Notes (optional)", notes)
        val scroll = ScrollView(this).apply { addView(form) }
        val dialog = AlertDialog.Builder(this).setTitle(if (existing == null) "Add batch" else "Edit batch")
            .setView(scroll).setNegativeButton("Cancel", null).setPositiveButton("Save", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (busy) { toast("Please wait for the current request."); return@setOnClickListener }
                val code = barcode.text.toString().trim()
                val count = quantity.text.toString().toIntOrNull()
                if (name.text.isBlank() || count == null || count !in 1..9999 || date.text.isBlank()) {
                    lookupStatus.text = "Enter a name, expiry date and quantity from 1 to 9999."
                    return@setOnClickListener
                }

                val item = Item(existing?.id ?: 0, name.text.toString(), code, date.text.toString(), count,
                    location.text.toString(), notes.text.toString(), if (code == imageBarcode) imageUrl else "")
                request(mutation = true, action = { FoodStashApi(base).save(item) }) {
                    dialog.dismiss()
                    refresh()
                }
            }
            if (scanned.isNotEmpty() && seed == null) lookupButton.performClick()
        }
        dialog.show()
    }

    private fun handleScannedBarcode(code: String) {
        request(action = { FoodStashApi(base).items() }) { freshItems ->
            items = freshItems
            inventoryLoaded = true
            showInventory()
            val matches = Contracts.matchingBarcode(freshItems, code)
            if (matches.isEmpty()) {
                editItem(null, code)
            } else {
                AlertDialog.Builder(this).setTitle("Already in your pantry")
                    .setMessage("${matches.first().name} has ${matches.size} matching batch(es).")
                    .setPositiveButton("Add batch") { _, _ -> editItem(null, code, matches.first()) }
                    .setNeutralButton("Remove 1") { _, _ ->
                        val batches = matches.map { "${it.name} · expires ${it.expiresOn} · quantity ${it.quantity}" }.toTypedArray()
                        AlertDialog.Builder(this).setTitle("Choose a batch")
                            .setItems(batches) { _, index ->
                                request(mutation = true, action = { FoodStashApi(base).consume(matches[index].id) }) { refresh() }
                            }.setNegativeButton("Cancel", null).show()
                    }.setNegativeButton("Cancel", null).show()
            }
        }
    }

    private fun showScanner() {
        stopScanner()
        scanActive = true
        scanBack.isEnabled = true
        val generation = ++scanGeneration
        val scanHandled = AtomicBoolean(false)
        val activeScanner = BarcodeScanning.getClient()
        scanner = activeScanner
        val layout = screen("Scan a food barcode")
        layout.addView(label("Point the camera at an EAN or UPC barcode. Hold steady while we look it up.", 15f))
        val preview = PreviewView(this).apply {
            contentDescription = "Camera preview for scanning a barcode"
            setBackgroundColor(ink)
        }
        layout.addView(preview, LinearLayout.LayoutParams(-1, 0, 1f))
        layout.addView(space(12))
        layout.addView(button("Cancel") { stopScanner(); showInventory() })
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            if (!scanActive || scanGeneration != generation || isDestroyed) return@addListener
            try {
                provider = future.get()
                val cameraPreview = Preview.Builder().build().also { it.setSurfaceProvider(preview.surfaceProvider) }
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                analysis.setAnalyzer(cameraWorker) { frame -> analyze(frame, generation, scanHandled, activeScanner) }
                provider?.unbindAll()
                provider?.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, cameraPreview, analysis)
            } catch (e: Exception) {
                stopScanner(); showInventory(); toast("Camera unavailable: ${e.localizedMessage}")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    @androidx.annotation.OptIn(androidx.camera.core.ExperimentalGetImage::class)
    private fun analyze(frame: ImageProxy, generation: Int, scanHandled: AtomicBoolean, activeScanner: BarcodeScanner) {
        val image = frame.image
        if (image == null || scanHandled.get()) { frame.close(); return }
        fun reportFailure(error: Exception) {
            if (scanHandled.compareAndSet(false, true)) runOnUiThread {
                if (scanActive && scanGeneration == generation) {
                    stopScanner(); showInventory()
                    toast("Barcode scanner failed: ${error.localizedMessage}")
                }
            }
        }
        try {
            activeScanner.process(InputImage.fromMediaImage(image, frame.imageInfo.rotationDegrees))
            .addOnSuccessListener { results ->
                val code = results.firstNotNullOfOrNull { it.rawValue?.takeIf(Contracts::lookupBarcode) }
                if (code != null && scanHandled.compareAndSet(false, true)) {
                    runOnUiThread {
                        if (scanActive && scanGeneration == generation) {
                            stopScanner(); showInventory(); handleScannedBarcode(code)
                        }
                    }
                }
            }
            .addOnFailureListener { error -> reportFailure(error) }
            .addOnCompleteListener { frame.close() }
        } catch (error: RuntimeException) {
            frame.close()
            reportFailure(error)
        }
    }

    private fun stopScanner() {
        scanActive = false
        scanBack.isEnabled = false
        scanGeneration++
        provider?.unbindAll()
        provider = null
        scanner?.close()
        scanner = null
    }
}
