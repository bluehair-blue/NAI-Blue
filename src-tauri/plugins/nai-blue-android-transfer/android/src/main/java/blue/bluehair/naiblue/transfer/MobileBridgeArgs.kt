package blue.bluehair.naiblue.transfer

import app.tauri.annotation.InvokeArg

@InvokeArg
class ExportToGalleryItemArg {
    lateinit var relativePath: String
    var albumSubdir: String? = null
    lateinit var displayName: String
    lateinit var mimeType: String
}

@InvokeArg
class ExportToGalleryArgs {
    var items: List<ExportToGalleryItemArg> = emptyList()
}

@InvokeArg
class RenameGalleryExportArgs {
    lateinit var mediaUri: String
    lateinit var newDisplayName: String
}

@InvokeArg
class SetKeepScreenOnArgs {
    var enabled: Boolean = false
}

@InvokeArg
class NotifyGenerationPausedArgs {
    var kind: String? = null
    lateinit var title: String
    lateinit var body: String
    var doneCount: Int = 0
    var totalCount: Int = 0
}
