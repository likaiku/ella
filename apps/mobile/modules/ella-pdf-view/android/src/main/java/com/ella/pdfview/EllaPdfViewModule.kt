package com.ella.pdfview

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** A PDF drawn with the system PdfRenderer; Android's WebView cannot show one. */
class EllaPdfViewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("EllaPdfView")

    View(EllaPdfView::class) {
      Events("onLoadError")
      Prop("uri") { view: EllaPdfView, uri: String -> view.load(uri) }
      OnViewDestroys { view: EllaPdfView -> view.release() }
    }
  }
}
