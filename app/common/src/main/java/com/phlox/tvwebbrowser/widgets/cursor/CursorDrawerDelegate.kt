package com.phlox.tvwebbrowser.widgets.cursor

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Point
import android.graphics.PointF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import com.phlox.tvwebbrowser.AppContext
import com.phlox.tvwebbrowser.Config
import com.phlox.tvwebbrowser.utils.Utils
import kotlin.math.hypot
import kotlin.math.max

/**
 * The virtual cursor: movement, the selection keys, visibility timing, press and grab state.
 * Movement comes as a direction vector ([setDirection]), not as keys: a `DPADNavigationEventsAdapter`
 * makes it of the D-pad keys, the hat and the sticks of game controllers.
 * The concrete work goes to collaborators: [CursorRenderer] (drawing), a [PointerEmulator] (the
 * synthetic click/drag stream: a finger or a mouse, see [pointerMode]), [CursorScroller] (scrolling
 * at the edges, including the scroll hack) and [PinchZoomGesture].
 *
 * [surface] is the view the cursor is drawn over and moves in; synthetic events go to [target].
 */
class CursorDrawerDelegate(val context: Context, val surface: View, private val target: PointerTarget) {
    private val touchEmulator = TouchEmulator(target)
    private val mouseEmulator = MouseEmulator(target)
    private val renderer = CursorRenderer(context)
    private val scroller = CursorScroller(surface, touchEmulator)
    private val pinchZoom = PinchZoomGesture(surface, target)

    /** The emulator [pointerMode] selects; every synthetic pointer event of the cursor goes through it */
    private var pointer: PointerEmulator = touchEmulator

    /**
     * How the cursor talks to the page, a finger or a mouse. The engine sets it (a mouse for pages
     * in the desktop view). Switching it ends the gesture in flight first.
     */
    var pointerMode: PointerMode = PointerMode.TOUCH
        set(value) {
            if (field == value) return
            // the stream in flight belongs to the old emulator: it is closed before the swap, and
            // the grab mode ends with it (it means another thing for the other mode)
            cancelActiveGestures()
            field = value
            pointer = if (value == PointerMode.MOUSE) mouseEmulator else touchEmulator
            scroller.pointer = pointer
        }

    private var cursorRadiusAnimationMultiplier: Float = 1f
    /** Pixels per frame cap baseline from the screen size (see [updateAdaptiveMetrics]); scaled by [Config.cursorMaxSpeedPercent]. */
    private var maxSpeedBaselinePx: Float = 0f
    private var scrollStartPadding = 100
    /** Scales the acceleration with the screen, so the time to reach the cap stays the same */
    private var accelerationScreenScale: Float = 1f
    /** The step of the last tap (surface pixels), the base of the speed when a held key starts moving on */
    private var lastStepPx: Float = 0f
    /** Consecutive taps in the same direction accelerate the step (see TAP_STREAK_*) */
    private var tapStreak = 0
    private var lastTapTime = 0L
    private var lastTapDx = 0f
    private var lastTapDy = 0f
    /** A held key that starts continuous movement moves at least at the speed of its step */
    private var startMovementWithTapSpeed = false
    /** Where the cursor moves, each component in -1..1; (0, 0) while it stands */
    private val cursorDirection = PointF(0f, 0f)
    val cursorPosition = PointF(0f, 0f)
    /** Pixels per frame along [cursorDirection]: grows with the acceleration up to the cap */
    private var cursorSpeed = 0f
    private var lastCursorUpdate = SystemClock.uptimeMillis() - CURSOR_DISAPPEAR_TIMEOUT
    /** The cursor is pressed: the click key is held, or a finger holds the page in the grab mode */
    private var dpadCenterPressed = false
    /**
     * The cursor is pressed but the press is not sent yet; it waits for the cursor to move (a drag).
     * A mouse cannot cancel a press: its release is a click, and GeckoView keeps the pressed element
     * `:active` after a cancel. So the press of the click key in [PointerMode.MOUSE] waits for the
     * cursor to move or the key to go up (a click), and a long press, which opens the menu of the
     * cursor, leaves nothing in the page. The finger of the grab mode waits too: one that stood still
     * would be a long press of the page.
     */
    private var pressPending = false
    /** Where the press in the page started */
    private val pressPoint = PointF()
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    /** The part of a pixel the grab mode of a mouse has not scrolled yet */
    private val scrollRemainder = PointF()
    private val tmpPointF = PointF()
    var callback: Callback? = null
    /**
     * Looks for an interactive element of the page in the direction of a first D-pad press and finds its
     * center in surface pixels (null if the page has none, or the engine can not look it up). The cursor
     * jumps there and highlights it instead of taking its step; without a target the step is taken.
     * The result may come asynchronously; it is dropped when the cursor moved or continuous movement began.
     */
    var snapProvider: SnapProvider? = null
    interface SnapProvider {
        /**
         * Finds the next interactive element in the direction. Only a target whose center is at most
         * [maxJumpPx] away from the cursor is a snap; farther ones are left to the cursor step.
         */
        fun findTarget(directionX: Float, directionY: Float, fromX: Float, fromY: Float, maxJumpPx: Float,
                       onResult: (PointF?) -> Unit)
        /** Removes the highlight of the target last found */
        fun clearHighlight() {}
    }
    private var snapSeq = 0
    private var snapPending = false
    private var snapDirectionX = 0f
    private var snapDirectionY = 0f
    private var snapPressedAt = 0L
    /** The page shows the highlight of the target last snapped to */
    private var snapHighlightVisible = false
    private val snapFallbackRunnable = Runnable { onSnapTimeout(snapSeq) }
    var customScrollCallback: CustomScrollCallback?
        get() = scroller.customScrollCallback
        set(value) {
            scroller.customScrollCallback = value
        }
    private val cursorHideRunnable = Runnable { surface.invalidate() }
    private val mainHandler = Handler(Looper.getMainLooper())
    /**
     * The grab mode, turned on from the menu of the cursor and left with the click key or Back. As a
     * finger it holds the page and the cursor drags it. As a mouse, where a held button would select
     * text, it scrolls: the cursor stands and the directions turn the wheel over the element under it.
     */
    private var grabMode = false
        set(value) {
            if (field == value) return
            field = value
            callback?.onGrabModeChanged(value)
        }

    //handle long press
    private val longPressRunnable = Runnable {
        // End the synthetic pointer stream before clearing state. Otherwise the page still has an
        // active pointer while dpadCenterPressed is false — scroll-hack or the next frame can inject
        // another ACTION_DOWN, which yields ACTION_CANCEL + ACTION_DOWN and a spurious tap.
        if (dpadCenterPressed) {
            endPress(cancel = true)
            if (pointerMode == PointerMode.MOUSE && target.contextClickOnLongPress) {
                pointer.contextClick(cursorPosition.x, cursorPosition.y)
            }
        }
        surface.keyDispatcherState.reset(this@CursorDrawerDelegate)
        grabMode = false
        callback?.onLongPress(cursorPosition.x.toInt(), cursorPosition.y.toInt())
    }

    /** The click key went down: a finger touches at once, a mouse waits (see [pressPending]) */
    private fun startPress() {
        // the hack of the edges may have a drag in flight: the press is a gesture of its own
        scroller.cancelScrollHack()
        dpadCenterPressed = true
        if (pointerMode == PointerMode.MOUSE) {
            pressPending = true
            // A mouse hovers where it presses. The cursor may not have moved since the page loaded,
            // and a long press needs the page to know the element under it well before the menu
            // asks (WebView finds the link of the menu from the last hovered element).
            pointer.move(cursorPosition.x, cursorPosition.y, false)
        } else {
            pressPoint.set(cursorPosition)
            pointer.press(cursorPosition.x, cursorPosition.y)
        }
    }

    /** Sends the press that waited, at the point where it began */
    private fun flushPendingPress(x: Float, y: Float) {
        if (pressPending) {
            pressPending = false
            pressPoint.set(x, y)
            pointer.press(x, y)
        }
    }

    /** Releases (a click) or cancels the press; a press that did not start is clicked or dropped */
    private fun endPress(cancel: Boolean) {
        if (!dpadCenterPressed) return
        dpadCenterPressed = false
        if (pressPending) {
            pressPending = false
            if (!cancel) {
                pointer.press(cursorPosition.x, cursorPosition.y)
                pointer.release(cursorPosition.x, cursorPosition.y)
            }
        } else if (cancel) {
            pointer.cancel(cursorPosition.x, cursorPosition.y)
        } else {
            pointer.release(cursorPosition.x, cursorPosition.y)
        }
    }

    private val isCursorDisappear: Boolean
        get() {
            val newTime = SystemClock.uptimeMillis()
            return newTime - lastCursorUpdate > CURSOR_DISAPPEAR_TIMEOUT
        }

    private fun scheduleCursorHide() {
        mainHandler.removeCallbacks(cursorHideRunnable)
        mainHandler.postDelayed(cursorHideRunnable, CURSOR_DISAPPEAR_TIMEOUT.toLong())
    }

    interface Callback {
        fun onLongPress(x: Int, y: Int)
        fun onGrabModeChanged(grabMode: Boolean) {}
    }

    interface CustomScrollCallback {
        fun onScroll(scrollX: Int, scrollY: Int): Boolean
    }

    fun init() {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val displaySize = Point()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getSize(displaySize)
        updateAdaptiveMetrics(max(displaySize.x, displaySize.y), minOf(displaySize.x, displaySize.y))
    }

    /** The step and the speed follow the screen: bigger screens move proportionally faster and scroll at wider edges */
    private fun updateAdaptiveMetrics(width: Int, height: Int) {
        val longSide = max(max(width, height), 1)
        val shortSide = max(minOf(width, height), 1)
        maxSpeedBaselinePx = longSide / 25f
        scrollStartPadding = (shortSide / 15).coerceAtLeast(1)
        //the acceleration keeps the time-to-cap of a 1920 px wide screen
        accelerationScreenScale = (maxSpeedBaselinePx / REFERENCE_SPEED_BASELINE_PX).coerceIn(0.25f, 3f)
    }

    fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        cursorPosition.set(w / 2.0f, h / 2.0f)
        updateAdaptiveMetrics(w, h)
        scroller.onSizeChanged(w, h)
        scheduleCursorHide()
    }

    /** Shows the cursor at the point of the surface (kept inside it) */
    fun moveTo(x: Float, y: Float) {
        invalidateSnap()
        clearSnapHighlight()
        resetTapStreak()
        cursorPosition.set(bound(x, 0f, (surface.width - 1).toFloat()), bound(y, 0f, (surface.height - 1).toFloat()))
        if (!dpadCenterPressed) {
            // a mouse hovers the new place, a finger in the air reports nothing
            pointer.move(cursorPosition.x, cursorPosition.y, false)
        }
        animateAppearing()
    }

    /** Drops a snap lookup in flight and its fallback; its result is no longer wanted */
    private fun invalidateSnap() {
        val hadPending = snapPending
        snapSeq++
        snapPending = false
        surface.removeCallbacks(snapFallbackRunnable)
        if (hadPending) {
            //the page may have highlighted a target of the dropped lookup
            snapHighlightVisible = false
            snapProvider?.clearHighlight()
        }
    }

    /** Removes the highlight of the snap target, if there is one */
    private fun clearSnapHighlight() {
        if (!snapHighlightVisible) return
        snapHighlightVisible = false
        snapProvider?.clearHighlight()
    }

    /** Called when the page changes or its view is dropped: a lookup of the old page is never applied */
    fun onPageChanged() {
        invalidateSnap()
        clearSnapHighlight()
        resetTapStreak()
        startMovementWithTapSpeed = false
    }

    private fun resetTapStreak() {
        tapStreak = 0
        lastTapTime = 0L
    }

    /**
     * Ends everything the page still believes is in flight (the press, the scroll hack, the hover
     * of a mouse) and stops the movement. Called when the cursor is turned off or its [pointerMode]
     * changes: from then on the key up events can no longer reach the cursor, so without this the
     * page would keep a stuck pointer. The grab mode ends too.
     */
    fun cancelActiveGestures() {
        surface.removeCallbacks(longPressRunnable)
        surface.removeCallbacks(cursorUpdateRunnable)
        surface.removeCallbacks(startMovementRunnable)
        invalidateSnap()
        clearSnapHighlight()
        resetTapStreak()
        startMovementWithTapSpeed = false
        endPress(cancel = true)
        grabMode = false
        scroller.cancelScrollHack()
        pointer.detach()
        cursorDirection.set(0f, 0f)
        cursorSpeed = 0f
        // null while the view is not attached to a window
        surface.keyDispatcherState?.reset(this)
        surface.postInvalidate()
    }

    fun canHandleBackNavigation(): Boolean {
        return grabMode
    }

    fun handleBackNavigation() {
        if (grabMode) {
            exitGrabMode()
        }
    }

    /**
     * Sets where the cursor moves: [x] and [y] in -1..1 (left and up are negative). Keys and the hat
     * give whole steps (a diagonal is (1, 1)), a stick its deflection. A [discrete] press of a
     * direction key moves the cursor one exact step at once (see `Config.cursorStepDp`) and only
     * starts the continuous movement if the key stays held; without it the cursor moves with the
     * acceleration from the first frame, as a stick does. The speed grows with the acceleration of
     * the settings up to their cap and is scaled by the vector, so a new vector steers the moving
     * cursor without stopping it; (0, 0) stops it at once. A cursor that is hidden shows again when
     * it starts moving.
     */
    fun setDirection(x: Float, y: Float, discrete: Boolean = false) {
        val newX = bound(x, 1f)
        val newY = bound(y, 1f)
        val wasMoving = cursorDirection.x != 0f || cursorDirection.y != 0f
        cursorDirection.set(newX, newY)
        if (newX == 0f && newY == 0f) {
            surface.removeCallbacks(startMovementRunnable)
            startMovementWithTapSpeed = false
            if (wasMoving) {
                // the next frame ends the loop and schedules the hiding
                cursorSpeed = 0f
                scroller.cancelScrollHack()
            }
            return
        }
        if (!wasMoving) {
            surface.removeCallbacks(startMovementRunnable)
            if (discrete && !(grabMode && grabScrolls) && !dpadCenterPressed) {
                val provider = snapProvider
                if (provider != null && !grabMode) {
                    //a tap may jump to the next interactive element; without one it takes its step
                    requestSnap(provider, newX, newY)
                } else {
                    if (applyStep(newX, newY)) {
                        // a tap is one step; only a held key starts to accelerate
                        surface.postDelayed(startMovementRunnable, CURSOR_STEP_HOLD_DELAY)
                    } else {
                        startMovement()
                    }
                }
            } else if (discrete && !(grabMode && grabScrolls) && applyStep(newX, newY)) {
                surface.postDelayed(startMovementRunnable, CURSOR_STEP_HOLD_DELAY)
            } else {
                startMovement()
            }
        } else if (snapPending && (newX != snapDirectionX || newY != snapDirectionY)) {
            //a new direction while a snap lookup is in flight: look it up anew or start moving
            val provider = snapProvider
            if (discrete && provider != null && !grabMode && !dpadCenterPressed) {
                requestSnap(provider, newX, newY)
            } else {
                invalidateSnap()
                startMovement()
            }
        }
    }

    /** Asks the page for the next interactive element in the direction of a D-pad press */
    private fun requestSnap(provider: SnapProvider, directionX: Float, directionY: Float) {
        invalidateSnap()
        val seq = snapSeq
        snapPending = true
        snapDirectionX = directionX
        snapDirectionY = directionY
        snapPressedAt = SystemClock.uptimeMillis()
        surface.postDelayed(snapFallbackRunnable, SNAP_TIMEOUT_MS)
        provider.findTarget(directionX, directionY, cursorPosition.x, cursorPosition.y, maxSnapJumpPx()) { target ->
            //some providers answer synchronously, others on a later main-loop turn
            if (Looper.myLooper() == Looper.getMainLooper()) {
                onSnapResult(seq, target)
            } else {
                surface.post { onSnapResult(seq, target) }
            }
        }
    }

    /** A snap is a short hop to a nearby control, not a teleport across the page */
    private fun maxSnapJumpPx(): Float {
        val step = Utils.D2P(context, AppContext.provideConfig().cursorStepDp.toFloat())
        val shortSide = minOf(surface.width, surface.height).toFloat()
        val stepLimit = step * SNAP_MAX_JUMP_STEPS
        return if (shortSide > 0f) minOf(stepLimit, shortSide * SNAP_MAX_JUMP_SCREEN_FRACTION) else stepLimit
    }

    private fun onSnapTimeout(seq: Int) {
        if (!snapPending || seq != snapSeq) return
        snapPending = false
        //the page may finish the lookup later and highlight a target: the highlight is not wanted
        snapHighlightVisible = false
        snapProvider?.clearHighlight()
        finishSnap(null)
    }

    private fun onSnapResult(seq: Int, target: PointF?) {
        if (!snapPending || seq != snapSeq) return
        snapPending = false
        surface.removeCallbacks(snapFallbackRunnable)
        finishSnap(target)
    }

    private fun finishSnap(target: PointF?) {
        val width = surface.width
        val height = surface.height
        if (target != null && width > 0 && height > 0 && !grabMode) {
            val tx = bound(target.x, 0f, (width - 1).toFloat())
            val ty = bound(target.y, 0f, (height - 1).toFloat())
            val fromX = cursorPosition.x
            val fromY = cursorPosition.y
            cursorPosition.set(tx, ty)
            snapHighlightVisible = true
            //the jump is not a step: a held key starts moving on at the speed of an ordinary step
            lastStepPx = Utils.D2P(context, AppContext.provideConfig().cursorStepDp.toFloat())
            //a snap is not a repeated tap of the cursor step
            resetTapStreak()
            flushPendingPress(fromX, fromY)
            pointer.move(cursorPosition.x, cursorPosition.y, dpadCenterPressed)
            val wasHidden = isCursorDisappear
            if (wasHidden) {
                animateAppearing()
            } else {
                lastCursorUpdate = SystemClock.uptimeMillis()
                scheduleCursorHide()
                surface.invalidate()
            }
            startMovementWithTapSpeed = true
            //a held direction goes on moving from the target after the hold delay
            if (cursorDirection.x != 0f || cursorDirection.y != 0f) {
                val elapsed = SystemClock.uptimeMillis() - snapPressedAt
                val delay = (CURSOR_STEP_HOLD_DELAY - elapsed).coerceAtLeast(0L)
                surface.removeCallbacks(startMovementRunnable)
                surface.postDelayed(startMovementRunnable, delay)
            }
            return
        }
        //no interactive element: the press takes its ordinary step
        snapHighlightVisible = false
        val dirX = snapDirectionX
        val dirY = snapDirectionY
        if (applyStep(dirX, dirY)) {
            startMovementWithTapSpeed = true
            //only a direction still held starts to accelerate
            if (cursorDirection.x != 0f || cursorDirection.y != 0f) {
                val elapsed = SystemClock.uptimeMillis() - snapPressedAt
                val delay = (CURSOR_STEP_HOLD_DELAY - elapsed).coerceAtLeast(0L)
                surface.removeCallbacks(startMovementRunnable)
                surface.postDelayed(startMovementRunnable, delay)
            }
        } else if (cursorDirection.x != 0f || cursorDirection.y != 0f) {
            startMovement()
        }
    }

    /** Moves the cursor one step along the direction; true if it moved */
    private fun applyStep(directionX: Float, directionY: Float): Boolean {
        invalidateSnap()
        val baseStep = Utils.D2P(context, AppContext.provideConfig().cursorStepDp.toFloat())
        val length = hypot(directionX, directionY)
        if (baseStep <= 0f || length == 0f) return false
        val nx = directionX / length
        val ny = directionY / length
        //consecutive taps in the same direction go farther (a pause starts the plain step again)
        val now = SystemClock.uptimeMillis()
        val sameDirection = tapStreak > 0 && nx * lastTapDx + ny * lastTapDy > 0.7f
        if (!grabMode && sameDirection && now - lastTapTime <= TAP_STREAK_TIMEOUT_MS) {
            tapStreak = (tapStreak + 1).coerceAtMost(MAX_TAP_STREAK)
        } else {
            tapStreak = 1
        }
        lastTapTime = now
        lastTapDx = nx
        lastTapDy = ny
        val streakMultiplier = 1f + TAP_STREAK_ACCELERATION * (tapStreak - 1)
        val step = baseStep * streakMultiplier
        lastStepPx = step
        clearSnapHighlight()
        val fromX = cursorPosition.x
        val fromY = cursorPosition.y
        cursorPosition.offset(nx * step, ny * step)
        cursorPosition.x = bound(cursorPosition.x, 0f, (surface.width - 1).toFloat())
        cursorPosition.y = bound(cursorPosition.y, 0f, (surface.height - 1).toFloat())
        if (cursorPosition.x == fromX && cursorPosition.y == fromY) return false
        val wasHidden = isCursorDisappear
        // a held click key drags from where the press began
        flushPendingPress(fromX, fromY)
        pointer.move(cursorPosition.x, cursorPosition.y, dpadCenterPressed)
        if (wasHidden) {
            animateAppearing()
        } else {
            lastCursorUpdate = SystemClock.uptimeMillis()
            scheduleCursorHide()
            surface.invalidate()
        }
        return true
    }

    /** Starts the continuous movement of the cursor along [cursorDirection] */
    private fun startMovement() {
        invalidateSnap()
        clearSnapHighlight()
        lastCursorUpdate = SystemClock.uptimeMillis()
        if (startMovementWithTapSpeed && cursorSpeed <= 0f) {
            //a held direction starts at the speed of its step, not from a dead stop
            val cfg = AppContext.provideConfig()
            val speedCap = maxSpeedBaselinePx * (cfg.cursorMaxSpeedPercent / 100f)
            cursorSpeed = (lastStepPx * TAP_LAUNCH_SPEED_FACTOR).coerceAtMost(speedCap)
        }
        startMovementWithTapSpeed = false
        resetTapStreak()
        surface.removeCallbacks(cursorUpdateRunnable)
        surface.post(cursorUpdateRunnable)
    }

    private val startMovementRunnable = Runnable {
        if (cursorDirection.x != 0f || cursorDirection.y != 0f) startMovement()
    }

    /** The selection keys (a press of the cursor); directions come through [setDirection] */
    fun dispatchKeyEvent(event: KeyEvent): Boolean {
        when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A -> {
                // All selection keys are one press of the cursor; keyDispatcherState tracks each key
                // code apart, so a second one held during a press does not start another.
                if (event.action == KeyEvent.ACTION_DOWN &&
                    event.repeatCount == 0 &&
                    !surface.keyDispatcherState.isTracking(event)
                ) {
                    if (grabMode) {
                        // the key only leaves the grab mode, the page does not get it
                        exitGrabMode()
                    } else {
                        surface.keyDispatcherState.startTracking(event, this)
                        // the press works even when the cursor has hidden: the first press of OK must
                        // click, not only show the cursor, or it looks like a dead key on a video page
                        if (isCursorDisappear) animateAppearing()
                        if (!dpadCenterPressed) {
                            clearSnapHighlight()
                            invalidateSnap()
                            startPress()
                            surface.postInvalidate()
                            surface.postDelayed(longPressRunnable, LONG_PRESS_TIMEOUT)
                        }
                    }
                } else if (event.action == KeyEvent.ACTION_UP) {
                    surface.keyDispatcherState.handleUpEvent(event)
                    surface.removeCallbacks(longPressRunnable)
                    if (!grabMode) {
                        // End the press even if the cursor hid while the key was held: a press left
                        // open makes the page ignore the next clicks (its finger never came up)
                        val wasHidden = isCursorDisappear
                        endPress(cancel = false)
                        if (wasHidden) animateAppearing()
                        surface.postInvalidate()
                    }
                }

                return true
            }
        }
        return false
    }

    private fun bound(value: Float, max: Float): Float {
        return if (value > max) {
            max
        } else if (value < -max) {
            -max
        } else {
            value
        }
    }

    private fun bound(value: Float, min: Float, max: Float): Float {
        return if (value > max) {
            max
        } else if (value < min) {
            min
        } else {
            value
        }
    }

    fun dispatchDraw(canvas: Canvas) {
        if (grabMode || !isCursorDisappear) {
            val grab = when {
                !grabMode -> CursorRenderer.Grab.NONE
                grabScrolls -> CursorRenderer.Grab.SCROLL
                else -> CursorRenderer.Grab.DRAG
            }
            renderer.draw(canvas, cursorPosition, dpadCenterPressed, grab, cursorRadiusAnimationMultiplier)
        }
    }

    /** The grab mode scrolls under a standing cursor ([PointerMode.MOUSE]) rather than dragging */
    private val grabScrolls: Boolean
        get() = pointerMode == PointerMode.MOUSE

    /** Turns the grab mode on, see [grabMode] */
    fun goToGrabMode() {
        if (grabMode) return
        // a snap lookup or highlight of the page is not part of the grab
        invalidateSnap()
        clearSnapHighlight()
        resetTapStreak()
        startMovementWithTapSpeed = false
        // a press of the click key in flight belongs to a click, not to the grab
        surface.removeCallbacks(longPressRunnable)
        endPress(cancel = true)
        scrollRemainder.set(0f, 0f)
        grabMode = true
        if (!grabScrolls) {
            // the finger touches the page when the cursor starts to move
            dpadCenterPressed = true
            pressPending = true
        }
        surface.postInvalidate()
    }

    fun exitGrabMode() {
        if (!grabMode) return
        // A drag ends where it is (a release, as a finger lifted). A finger that did not move past
        // the touch slop is cancelled instead: its release would be a tap.
        val moved = PointF.length(cursorPosition.x - pressPoint.x, cursorPosition.y - pressPoint.y)
        endPress(cancel = pressPending || moved < touchSlop)
        grabMode = false
        surface.postInvalidate()
    }

    private val cursorUpdateRunnable = object : Runnable {
        override fun run() {
            mainHandler.removeCallbacks(cursorHideRunnable)

            val newTime = SystemClock.uptimeMillis()
            val dTime = newTime - lastCursorUpdate
            lastCursorUpdate = newTime

            if (cursorDirection.x == 0f && cursorDirection.y == 0f) {
                cursorSpeed = 0f
                scroller.cancelScrollHack()
                scheduleCursorHide()
                return
            }
            val cfg = AppContext.provideConfig()
            val speedCap = maxSpeedBaselinePx * (cfg.cursorMaxSpeedPercent / 100f)
            val acceleration = 0.05f * accelerationScreenScale *
                (cfg.cursorAccelerationPercent / 100f) * dTime
            cursorSpeed = (cursorSpeed + acceleration).coerceAtMost(speedCap)
            // each axis reaches the cap together with the speed, as when the axes were apart
            val speedX = cursorDirection.x * cursorSpeed
            val speedY = cursorDirection.y * cursorSpeed
            surface.removeCallbacks(longPressRunnable)
            if (grabMode && grabScrolls) {
                // the cursor stands and the page under it scrolls at the speed it would move at
                scrollRemainder.offset(speedX, speedY)
                val dx = scrollRemainder.x.toInt()
                val dy = scrollRemainder.y.toInt()
                scrollRemainder.offset(-dx.toFloat(), -dy.toFloat())
                scroller.scrollBy(dx, dy, cursorPosition, allowScrollHack = true)
                surface.invalidate()
                surface.post(this)
                return
            }
            tmpPointF.set(cursorPosition)
            cursorPosition.offset(speedX, speedY)
            if (cursorPosition.x < 0) {
                cursorPosition.x = 0f
            } else if (cursorPosition.x > surface.width - 1) {
                cursorPosition.x = (surface.width - 1).toFloat()
            }
            if (cursorPosition.y < 0) {
                cursorPosition.y = 0f
            } else if (cursorPosition.y > surface.height - 1) {
                cursorPosition.y = (surface.height - 1).toFloat()
            }
            var dx = 0
            var dy = 0
            if (cursorPosition.y > surface.height - scrollStartPadding) {
                if (speedY > 0) {
                    dy = speedY.toInt()
                }
            } else if (cursorPosition.y < scrollStartPadding) {
                if (speedY < 0) {
                    dy = speedY.toInt()
                }
            }
            if (cursorPosition.x > surface.width - scrollStartPadding) {
                if (speedX > 0) {
                    dx = speedX.toInt()
                }
            } else if (cursorPosition.x < scrollStartPadding) {
                if (speedX < 0) {
                    dx = speedX.toInt()
                }
            }
            if (dx != 0 || dy != 0) {
                // The scroll hack stays off while "click" is held (it would open a second synthetic
                // touch stream on top of the drag). A mouse ignores it: its wheel is no gesture.
                scroller.scrollBy(dx, dy, cursorPosition, allowScrollHack = !dpadCenterPressed)
            }
            // A finger reports a move only while "click" is held (the scroll hack runs its own
            // stream), a mouse hovers the rest of the time
            if (tmpPointF.x != cursorPosition.x || tmpPointF.y != cursorPosition.y) {
                // a drag starts where the key went down
                flushPendingPress(tmpPointF.x, tmpPointF.y)
                pointer.move(cursorPosition.x, cursorPosition.y, dpadCenterPressed)
            }

            surface.invalidate()
            surface.post(this)
        }
    }

    fun tryZoomIn() {
        pinchZoom.start(zoomIn = true)
    }

    fun tryZoomOut() {
        pinchZoom.start(zoomIn = false)
    }

    fun animateAppearing() {
        lastCursorUpdate = SystemClock.uptimeMillis()
        scheduleCursorHide()
        cursorRadiusAnimationMultiplier = 2f
        val animator = ValueAnimator.ofFloat(2f, 1f)
        animator.duration = 300
        animator.addUpdateListener { valueAnimator ->
            cursorRadiusAnimationMultiplier = valueAnimator.animatedValue as Float
            surface.postInvalidate()
        }
        animator.start()
    }

    fun hideCursor() {
        invalidateSnap()
        clearSnapHighlight()
        // the drag of the edges must not stay in the page while the cursor is away
        scroller.cancelScrollHack()
        if (grabMode) {
            exitGrabMode()
        } else {
            // a press already in the page is released as before, a mouse press that waited is dropped
            endPress(cancel = pressPending)
        }
        lastCursorUpdate = SystemClock.uptimeMillis() - CURSOR_DISAPPEAR_TIMEOUT
        surface.postInvalidate()
    }

    companion object {
        private const val CURSOR_DISAPPEAR_TIMEOUT = 5000
        /** How long a direction key must stay held before a step turns into continuous movement */
        private const val CURSOR_STEP_HOLD_DELAY = 350L
        /** How long a snap lookup of the page may take; after it the press falls back to its step */
        private const val SNAP_TIMEOUT_MS = 160L
        /** A snap jumps at most this many cursor steps ... */
        private const val SNAP_MAX_JUMP_STEPS = 6f
        /** ... and at most this part of the shorter side of the surface */
        private const val SNAP_MAX_JUMP_SCREEN_FRACTION = 0.10f
        /** Consecutive taps further apart start the step over */
        private const val TAP_STREAK_TIMEOUT_MS = 300L
        private const val MAX_TAP_STREAK = 5
        /** Each tap after the first goes this much farther, up to 2.2 times the step */
        private const val TAP_STREAK_ACCELERATION = 0.3f
        /** A held key that starts moving on keeps a part of the speed of its step */
        private const val TAP_LAUNCH_SPEED_FACTOR = 0.35f
        /** Speed baseline (pixels per frame) of a 1920 px wide screen with speed 100% */
        private const val REFERENCE_SPEED_BASELINE_PX = 1920f / 25f
        //100ms more to let underlying view handle long press first
        //idea to let geckoview handle long press first (and receive ContentDelegate.onContextMenu callback)
        //and if it doesn't handle it, then we handle it as long press
        private val LONG_PRESS_TIMEOUT = ViewConfiguration.getLongPressTimeout() + 100L
    }
}
