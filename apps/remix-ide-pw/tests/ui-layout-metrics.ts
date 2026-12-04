import { Locator } from '@playwright/test'

/** Measure the actual selected label, using the loaded browser font and padding. */
export async function selectedTextMetrics (select: Locator) {
  return select.evaluate(async (element: HTMLSelectElement) => {
    await document.fonts.ready
    const style = getComputedStyle(element)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const text = element.selectedOptions[0]?.textContent || ''
    const textWidth = context.measureText(text).width + (parseFloat(style.letterSpacing) || 0) * Math.max(0, text.length - 1)
    const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    return { text, textWidth, available, width: element.getBoundingClientRect().width }
  })
}
