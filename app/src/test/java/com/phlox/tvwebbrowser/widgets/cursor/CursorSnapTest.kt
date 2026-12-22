package com.phlox.tvwebbrowser.widgets.cursor

import android.app.Activity
import android.graphics.PointF
import android.os.Looper
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.time.Duration

/**
 * The D-pad snap of the virtual cursor: a tap jumps to the target of the page, and falls back to its step.
 */
@RunWith(RobolectricTestRunner::class)
class CursorSnapTest {
    private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val surface = View(activity).also {
        activity.setContentView(it)
        it.layout(0, 0, 1920, 1080)
    }
    private val delegate = CursorDrawerDelegate(activity, surface, object : PointerTarget {
        override val wheelScrollFactor: Float get() = 64f
        override val contextClickOnLongPress: Boolean get() = false
        override val mouseClicks: MouseClicks get() = MouseClicks.BUTTON_STATE
        override fun dispatchSyntheticTouch(event: android.view.MotionEvent) = true
        override fun dispatchSyntheticGenericMotion(event: android.view.MotionEvent) = true
    }).also { it.init() }

    private class Provider(val target: PointF?) : CursorDrawerDelegate.SnapProvider {
        var directions = ArrayList<Pair<Float, Float>>()
        var maxJumps = ArrayList<Float>()
        var highlightClears = 0
        var callback: ((PointF?) -> Unit)? = null
        override fun findTarget(directionX: Float, directionY: Float, fromX: Float, fromY: Float,
                                maxJumpPx: Float, onResult: (PointF?) -> Unit) {
            directions += directionX to directionY
            maxJumps += maxJumpPx
            callback = onResult
            if (target != null) onResult(target)
        }

        override fun clearHighlight() {
            highlightClears++
        }
    }

    @Test
    fun aTapJumpsToTheTargetOfThePage() {
        delegate.moveTo(100f, 100f)
        val provider = Provider(PointF(600f, 300f))
        delegate.snapProvider = provider

        delegate.setDirection(1f, 0f, discrete = true)
        delegate.setDirection(0f, 0f)

        assertEquals(listOf(1f to 0f), provider.directions)
        assertTrue(provider.maxJumps.single() > 0f)
        assertEquals(600f, delegate.cursorPosition.x, 0f)
        assertEquals(300f, delegate.cursorPosition.y, 0f)

        delegate.moveTo(50f, 50f)
        assertTrue(provider.highlightClears > 0)
    }

    @Test
    fun aTapWithoutATargetTakesItsStepAfterTheLookupTimesOut() {
        delegate.moveTo(100f, 200f)
        val provider = Provider(null)
        delegate.snapProvider = provider

        delegate.setDirection(1f, 0f, discrete = true)
        assertEquals(100f, delegate.cursorPosition.x, 0f)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(300))
        delegate.setDirection(0f, 0f)

        assertTrue(delegate.cursorPosition.x > 100f)
        assertTrue(provider.highlightClears > 0)
    }

    @Test
    fun aTargetThatArrivesAfterTheCursorMovedIsDropped() {
        delegate.moveTo(100f, 100f)
        val provider = Provider(null)
        delegate.snapProvider = provider

        delegate.setDirection(1f, 0f, discrete = true)
        delegate.moveTo(300f, 300f)
        provider.callback?.invoke(PointF(800f, 800f))

        assertEquals(300f, delegate.cursorPosition.x, 0f)
        assertEquals(300f, delegate.cursorPosition.y, 0f)
    }

    @Test
    fun theGrabModeDoesNotSnap() {
        delegate.moveTo(100f, 100f)
        val provider = Provider(PointF(600f, 300f))
        delegate.snapProvider = provider

        delegate.goToGrabMode()
        delegate.setDirection(1f, 0f, discrete = true)
        delegate.setDirection(0f, 0f)

        assertTrue(provider.directions.isEmpty())
        assertTrue(delegate.cursorPosition.x > 100f)
        delegate.handleBackNavigation()
    }
}
