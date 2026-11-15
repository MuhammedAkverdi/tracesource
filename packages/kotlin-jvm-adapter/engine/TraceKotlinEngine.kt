@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
@file:JvmName("TraceKotlinEngineKt")

import com.intellij.openapi.util.Disposer
import org.jetbrains.kotlin.KtRealSourceElementKind
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.cli.common.arguments.K2JVMCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.*
import org.jetbrains.kotlin.util.PerformanceManagerImpl
import org.jetbrains.kotlin.cli.pipeline.ArgumentsPipelineArtifact
import org.jetbrains.kotlin.cli.pipeline.jvm.JvmConfigurationPipelinePhase
import org.jetbrains.kotlin.cli.pipeline.jvm.JvmFrontendPipelinePhase
import org.jetbrains.kotlin.config.Services
import org.jetbrains.kotlin.config.KotlinCompilerVersion
import org.jetbrains.kotlin.fir.FirElement
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.expressions.FirFunctionCall
import org.jetbrains.kotlin.fir.expressions.FirAnonymousFunctionExpression
import org.jetbrains.kotlin.fir.expressions.FirSafeCallExpression
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.symbols.FirBasedSymbol
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import java.io.File
import java.util.Base64
import java.util.IdentityHashMap
import java.util.jar.JarFile
import java.util.zip.CRC32

// Private transport: base64 fields, no source text or compiler diagnostic bodies.
private fun record(vararg fields: Any) = fields.joinToString("\t") {
    Base64.getEncoder().encodeToString(it.toString().toByteArray(Charsets.UTF_8))
}

private class Collector : MessageCollector {
    var failed = false
    override fun clear() { failed = false }
    override fun hasErrors() = failed
    override fun report(severity: CompilerMessageSeverity, message: String, location: CompilerMessageSourceLocation?) {
        if (severity.isError) failed = true
    }
}

// K2 light-tree input normalizes CRLF/CR to LF. Evidence hashes the original
// UTF-8 bytes, so compiler offsets must be mapped to those original UTF-16 units.
// Exact full compiler-tree text equality proves the mapping; no location guessing.
private class SourceCoordinates(original: String, compilerSource: KtSourceElement, lastOffset: Int) {
    private val offsets = IntArray(original.length + 1)
    private val lineStarts = ArrayList<Int>().apply { add(0) }
    private val originalLength = original.length
    private val normalizedLength: Int
    init {
        val normalized = StringBuilder()
        var raw = 0
        while (raw < original.length) {
            val character = original[raw++]
            if (character == '\r') {
                if (raw < original.length && original[raw] == '\n') raw++
                normalized.append('\n')
                lineStarts.add(raw)
            } else {
                normalized.append(character)
                if (character == '\n') lineStarts.add(raw)
            }
            offsets[normalized.length] = raw
        }
        normalizedLength = normalized.length
        require(compilerSource.startOffset == 0 && compilerSource.endOffset == normalizedLength)
        require(lastOffset == normalizedLength)
        require(compilerSource.treeStructure.toString(compilerSource.lighterASTNode).toString() == normalized.toString())
    }
    fun originalOffset(offset: Int): Int {
        require(offset in 0..normalizedLength)
        return offsets[offset]
    }
    fun lineAndColumn(offset: Int): Pair<Int, Int> {
        require(offset in 0..originalLength)
        val found = lineStarts.binarySearch(offset)
        val line = if (found >= 0) found else -found - 2
        return line to (offset - lineStarts[line])
    }
}

private fun validateClasspath(paths: List<String>) {
    val classes = HashSet<String>()
    for (path in paths) JarFile(path).use { jar ->
        require(jar.manifest?.mainAttributes?.getValue("Class-Path").isNullOrBlank())
        val entries = HashSet<String>()
        for (entry in jar.entries()) {
            require(entries.add(entry.name))
            if (!entry.isDirectory) {
                val crc = CRC32()
                var size = 0L
                jar.getInputStream(entry).use { input ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        crc.update(buffer, 0, count)
                        size += count
                    }
                }
                require(size == entry.size && crc.value == entry.crc)
            }
            if (entry.name.endsWith(".class") && !entry.name.endsWith("module-info.class")) {
                require(!entry.name.startsWith("META-INF/versions/"))
                require(classes.add(entry.name))
            }
        }
    }
}

fun main(args: Array<String>) {
    val output = ArrayList<String>()
    val disposable = Disposer.newDisposable()
    try {
        val root = File(args[0]).canonicalFile
        val sourcePaths = generateSequence(::readlnOrNull).toList()
        val classpath = args.drop(4)
        validateClasspath(classpath)
        val arguments = K2JVMCompilerArguments().apply {
            freeArgs = sourcePaths.map { File(root, it).path }
            jdkHome = args[1]
            kotlinHome = args[2]
            jvmTarget = args[3]
            moduleName = "trace_kotlin_source"
            noStdlib = true
            noReflect = true
            this.classpath = classpath.joinToString(File.pathSeparator)
        }
        val collector = Collector()
        val grouping = GroupingMessageCollector(collector, false, false)
        val performance = PerformanceManagerImpl(org.jetbrains.kotlin.platform.jvm.JvmPlatforms.defaultJvmPlatform, "TRACE Kotlin FIR")
        val artifact = ArgumentsPipelineArtifact(arguments, Services.EMPTY, disposable, grouping, performance)
        val configuration = JvmConfigurationPipelinePhase.executePhase(artifact)
        val frontend = JvmFrontendPipelinePhase.executePhase(configuration)
        grouping.flush()
        check(!grouping.hasErrors() && !collector.hasErrors())
        // executePhase does not run the normal pipeline's diagnostic rendering action.
        // FIR parser/type/ambiguity errors live in this real compiler-owned collector.
        val diagnostics = requireNotNull(configuration.configuration.get(
            org.jetbrains.kotlin.cli.common.CLIConfigurationKeys.DIAGNOSTICS_COLLECTOR))
        check(!diagnostics.hasErrors && diagnostics.diagnostics.none {
            it.severity == org.jetbrains.kotlin.diagnostics.Severity.ERROR
        })
        val files = frontend!!.frontendOutput.outputs.flatMap { it.fir }
        check(files.size == sourcePaths.size)
        val symbols = IdentityHashMap<FirBasedSymbol<*>, String>()
        val nodes = IdentityHashMap<FirDeclaration, String>()
        val paths = IdentityHashMap<FirFile, String>()
        val coordinates = IdentityHashMap<FirFile, SourceCoordinates>()
        fun real(source: KtSourceElement?) = source != null && source.kind == KtRealSourceElementKind
        for (file in files) {
            val path = File(file.sourceFile!!.path).canonicalFile.relativeTo(root).invariantSeparatorsPath
            check(path in sourcePaths)
            paths[file] = path
            val mapping = SourceCoordinates(File(root, path).readText(Charsets.UTF_8),
                requireNotNull(file.source), file.sourceFileLinesMapping!!.lastOffset)
            coordinates[file] = mapping
            val moduleKey = "module:$path"
            output.add(record("NODE", moduleKey, "module", path, path, path, 1, 0, 0,
                mapping.originalOffset(file.sourceFileLinesMapping!!.lastOffset)))
            var owner: String? = moduleKey
            file.acceptChildren(object : FirVisitorVoid() {
                override fun visitElement(element: FirElement) {
                    val declaration = element as? FirDeclaration
                    val source = declaration?.source
                    val kind = when (element) {
                        is FirRegularClass -> "type"
                        is FirNamedFunction -> "callable"
                        is FirProperty -> if (!element.isLocal) "member" else null
                        else -> null
                    }
                    val supported = kind != null && declaration!!.origin.fromSource && !declaration.origin.generated && real(source)
                    val previous = owner
                    if (supported) {
                        val name: String
                        val fqName: String
                        val symbol: FirBasedSymbol<*>
                        when (element) {
                            is FirRegularClass -> { name = element.name.asString(); symbol = element.symbol; fqName = element.symbol.classId.asSingleFqName().asString() }
                            is FirNamedFunction -> { name = element.name.asString(); symbol = element.symbol; fqName = element.symbol.callableId.asSingleFqName().asString() }
                            is FirProperty -> { name = element.name.asString(); symbol = element.symbol; fqName = element.symbol.callableId!!.asSingleFqName().asString() }
                            else -> error("unsupported")
                        }
                        val start = mapping.originalOffset(source!!.startOffset)
                        val end = mapping.originalOffset(source.endOffset)
                        val (line, column) = mapping.lineAndColumn(start)
                        val key = "$kind:$path:$start:$end"
                        // Location disambiguates overloads/local declarations; names never resolve calls.
                        val canonical = "$fqName@$path:$start:$end"
                        symbols[symbol] = key
                        nodes[declaration] = key
                        output.add(record("NODE", key, kind, name, canonical, path, line + 1, column, start, end))
                        // Direct containment requires a represented immediate owner.
                        // A declaration below an unsupported boundary remains an exact
                        // standalone node and can own its own represented children.
                        previous?.let { parent ->
                            output.add(record("RELATION", "contains:$parent:$key", "contains", parent, key, path, line + 1, column, start, end))
                        }
                        owner = key
                    } else if (declaration != null || element is FirAnonymousFunctionExpression) {
                        // Never bridge an unrepresented semantic ownership container.
                        // This includes local properties, accessors, constructors,
                        // initializers, anonymous objects/functions and enum entries.
                        owner = null
                    }
                    element.acceptChildren(this)
                    owner = previous
                }
            })
        }
        for (file in files) {
            var caller: String? = null
            val safeCallSources = IdentityHashMap<FirElement, KtSourceElement>()
            file.acceptChildren(object : FirVisitorVoid() {
                override fun visitElement(element: FirElement) {
                    val previous = caller
                    if (element is FirDeclaration) caller = if (element is FirNamedFunction) nodes[element] else null
                    // A lambda/initializer call is not a direct call owned by its enclosing function.
                    if (element is FirAnonymousFunctionExpression) caller = null
                    // K2 gives a safe-call selector a synthetic source. Only the compiler's
                    // exact direct selector can borrow the real enclosing safe-call anchor.
                    if (element is FirSafeCallExpression && real(element.source)) {
                        safeCallSources[element.selector] = element.source!!
                    }
                    val callSource = if (real(element.source)) element.source else safeCallSources[element]
                    if (element is FirFunctionCall && caller != null && callSource != null) {
                        val reference = element.calleeReference as? FirResolvedNamedReference
                        val target = reference?.resolvedSymbol?.let { symbols[it] }
                        if (target != null && reference.resolvedSymbol.fir is FirNamedFunction) {
                            val source = callSource
                            val mapping = coordinates[file]!!
                            val start = mapping.originalOffset(source.startOffset)
                            val end = mapping.originalOffset(source.endOffset)
                            val (line, column) = mapping.lineAndColumn(start)
                            val path = paths[file]!!
                            output.add(record("RELATION", "calls:$caller:$target:$start:$end", "calls", caller!!, target, path, line + 1, column, start, end))
                        }
                    }
                    element.acceptChildren(this)
                    caller = previous
                }
            })
        }
        println(record("OK", KotlinCompilerVersion.VERSION))
        output.sorted().forEach(::println)
    } catch (error: Throwable) {
        println(record("ERROR", "SEMANTIC_INPUT_REJECTED", error.javaClass.simpleName,
            error.stackTrace.firstOrNull { it.fileName == "TraceKotlinEngine.kt" }?.lineNumber ?: 0))
    } finally {
        Disposer.dispose(disposable)
    }
}
