import 'dart:async';
import 'dart:isolate';

import 'package:flutter/widgets.dart' show ChangeNotifier;
import 'package:flutter_saf/flutter_saf.dart';
import 'package:venera/foundation/app.dart';
import 'package:venera/foundation/appdata.dart';
import 'package:venera/foundation/comic_source/comic_source.dart';
import 'package:venera/foundation/comic_type.dart';
import 'package:venera/foundation/local.dart';
import 'package:venera/foundation/log.dart';
import 'package:venera/foundation/res.dart';
import 'package:venera/network/images.dart';
import 'package:venera/utils/ext.dart';
import 'package:venera/utils/file_type.dart';
import 'package:venera/utils/io.dart';
import 'package:zip_flutter/zip_flutter.dart';

import 'download_retry.dart';
import 'file_downloader.dart';

abstract class DownloadTask with ChangeNotifier {
  /// 0-1
  double get progress;

  bool get isError;

  bool get isPaused;

  bool get isRetrying => false;

  /// bytes per second
  int get speed;

  void cancel();

  void pause();

  void resume();

  String get title;

  String? get cover;

  String get message;

  /// Compact progress counter shown even while paused/queued (e.g. "72/145").
  String get progressText => "";

  /// root path for the comic. If null, the task is not scheduled.
  String? path;

  /// convert current state to json, which can be used to restore the task
  Map<String, dynamic> toJson();

  LocalComic toLocalComic();

  String get id;

  ComicType get comicType;

  static DownloadTask? fromJson(Map<String, dynamic> json) {
    switch (json["type"]) {
      case "ImagesDownloadTask":
        return ImagesDownloadTask.fromJson(json);
      default:
        return null;
    }
  }

  @override
  bool operator ==(Object other) {
    return other is DownloadTask &&
        other.id == id &&
        other.comicType == comicType;
  }

  @override
  int get hashCode => Object.hash(id, comicType);
}

class ImagesDownloadTask extends DownloadTask with _TransferSpeedMixin {
  final ComicSource source;

  final String comicId;

  /// comic details. If null, the comic details will be fetched from the source.
  ComicDetails? comic;

  /// chapters to download. If null, all chapters will be downloaded.
  final List<String>? chapters;

  @override
  String get id => comicId;

  @override
  ComicType get comicType => ComicType(source.key.hashCode);

  String? comicTitle;

  ImagesDownloadTask({
    required this.source,
    required this.comicId,
    this.comic,
    this.chapters,
    this.comicTitle,
  });

  @override
  void cancel() {
    _isRunning = false;
    LocalManager().removeTask(this);
    LocalManager().syncDownloadService();
    var local = LocalManager().find(id, comicType);
    if (path != null) {
      if (local == null) {
        Future.sync(() async {
          var tasks = this.tasks.values.toList();
          for (var i = 0; i < tasks.length; i++) {
            if (!tasks[i].isComplete) {
              tasks[i].cancel();
              await tasks[i].wait();
            }
          }
          try {
            await Directory(path!).delete(recursive: true);
          }
          catch(e) {
            Log.error("Download", "Failed to delete directory: $e");
          }
        });
      } else if (chapters != null) {
        for (var c in chapters!) {
          var dir = Directory(FilePath.join(path!, c));
          if (dir.existsSync()) {
            dir.deleteSync(recursive: true);
          }
        }
      }
    }
  }

  @override
  String? get cover => _cover ?? comic?.cover;

  @override
  String get message => _message;

  @override
  String get progressText =>
      _totalCount == 0 ? "" : "$_downloadedCount/$_totalCount";

  void _cancelPendingImageTasks() {
    var shouldRemove = <int>[];
    for (var entry in tasks.entries) {
      if (!entry.value.isComplete) {
        entry.value.cancel();
        shouldRemove.add(entry.key);
      }
    }
    for (var i in shouldRemove) {
      tasks.remove(i);
    }
  }

  @override
  void pause() {
    if (!_isRunning) {
      return;
    }
    _isRunning = false;
    _isRetrying = false;
    _message = "Paused";
    _currentSpeed = 0;
    _cancelPendingImageTasks();
    stopRecorder();
    notifyListeners();
    LocalManager().syncDownloadService();
  }

  @override
  double get progress => _totalCount == 0 ? 0 : _downloadedCount / _totalCount;

  bool _isRunning = false;

  bool _isError = false;

  bool _isRetrying = false;

  int _cooldownRetries = 0;

  String _message = "Fetching comic info...";

  String? _cover;

  /// All images to download, key is chapter name
  Map<String, List<String>>? _images;

  /// Downloaded image count
  int _downloadedCount = 0;

  /// Total image count
  int _totalCount = 0;

  /// Current downloading image index
  int _index = 0;

  /// Current downloading chapter, index of [_images]
  int _chapter = 0;

  var tasks = <int, _ImageDownloadWrapper>{};

  Set<String> _existingChapterFiles = const {};

  int get _maxConcurrentTasks =>
      (appdata.settings["downloadThreads"] as num).toInt();

  Directory _chapterSaveDir(int chapterIndex) {
    if (comic!.chapters != null) {
      return Directory(FilePath.join(
        path!,
        LocalManager.getChapterDirectoryName(
          _images!.keys.elementAt(chapterIndex),
        ),
      ));
    }
    return Directory(path!);
  }

  Future<Set<String>> _loadExistingFileNames(Directory dir) async {
    final names = <String>{};
    try {
      if (!await dir.exists()) {
        await dir.create(recursive: true);
        return names;
      }
      await for (var entity in dir.list()) {
        if (entity is File) {
          names.add(entity.name);
        }
      }
    } catch (_) {}
    return names;
  }

  void _scheduleTasks() {
    if (!_isRunning) {
      return;
    }
    var images = _images![_images!.keys.elementAt(_chapter)]!;
    var maxConcurrent = _maxConcurrentTasks < 1 ? 1 : _maxConcurrentTasks;
    var maxLookahead = maxConcurrent * 3;
    var windowEnd = _index + maxLookahead;
    if (windowEnd > images.length) {
      windowEnd = images.length;
    }
    var downloading = 0;
    for (var i = _index; i < windowEnd; i++) {
      if (downloading >= maxConcurrent) {
        return;
      }
      if (tasks[i] != null) {
        if (!tasks[i]!.isComplete) {
          downloading++;
        }
        if (tasks[i]!.error == null) {
          continue;
        }
      }
      Directory saveTo = _chapterSaveDir(_chapter);
      if (comic!.chapters != null && !saveTo.existsSync()) {
        saveTo.createSync(recursive: true);
      }
      var task = _ImageDownloadWrapper(
        this,
        _images!.keys.elementAt(_chapter),
        images[i],
        saveTo,
        i,
        _existingChapterFiles,
      );
      tasks[i] = task;
      task.wait().then((task) {
        if (task.isComplete && _isRunning) {
          _scheduleTasks();
        }
      });
      downloading++;
    }
  }

  Future<bool> _waitForCooldown(Duration duration) async {
    _isRetrying = true;
    var remaining = duration.inSeconds;
    while (remaining > 0 && _isRunning) {
      _message = "Retrying in ${remaining}s... ($_downloadedCount/$_totalCount)";
      notifyListeners();
      await Future.delayed(const Duration(seconds: 1));
      remaining--;
    }
    _isRetrying = false;
    if (!_isRunning) {
      return false;
    }
    _message = "$_downloadedCount/$_totalCount";
    notifyListeners();
    return true;
  }

  @override
  void resume() async {
    if (_isRunning) return;
    _isError = false;
    _isRetrying = false;
    _cooldownRetries = 0;
    _message = "Resuming...";
    _isRunning = true;
    notifyListeners();
    runRecorder();
    LocalManager().syncDownloadService();

    if (comic == null) {
      _message = "Fetching comic info...";
      notifyListeners();
      var res = await _runWithRetry(
        () async {
          var r = await source.loadComicInfo!(comicId);
          if (r.error) {
            throw r.errorMessage!;
          } else {
            return r.data;
          }
        },
        shouldContinue: () => _isRunning,
      );
      if (!_isRunning) {
        return;
      }
      if (res.error) {
        _setError("Error: ${res.errorMessage}");
        return;
      } else {
        comic = res.data;
      }
    }

    if (path == null) {
      try {
        var dir = await LocalManager().findValidDirectory(
          comicId,
          comicType,
          comic!.title,
        );
        if (!(await dir.exists())) {
          await dir.create();
        }
        path = dir.path;
      } catch (e, s) {
        Log.error("Download", e.toString(), s);
        _setError("Error: $e");
        return;
      }
    }

    await LocalManager().saveCurrentDownloadingTasks();

    if (_cover == null) {
      _message = "Downloading cover...";
      notifyListeners();
      var res = await _runWithRetry(
        () async {
          Uint8List? data;
          await for (var progress
              in ImageDownloader.loadThumbnail(comic!.cover, source.key)) {
            if (progress.imageBytes != null) {
              data = progress.imageBytes;
            }
          }
          if (data == null) {
            throw "Failed to download cover";
          }
          var fileType = detectFileType(data);
          var file = File(FilePath.join(path!, "cover${fileType.ext}"));
          file.writeAsBytesSync(data);
          return "file://${file.path}";
        },
        shouldContinue: () => _isRunning,
      );
      if (!_isRunning) {
        return;
      }
      if (res.error) {
        Log.error("Download", res.errorMessage!);
        _setError("Error: ${res.errorMessage}");
        return;
      } else {
        _cover = res.data;
        notifyListeners();
      }
      await LocalManager().saveCurrentDownloadingTasks();
    }

    if (_images == null) {
      if (comic!.chapters == null) {
        _message = "Fetching image list...";
        notifyListeners();
        var res = await _runWithRetry(
          () async {
            var r = await source.loadComicPages!(comicId, null);
            if (r.error) {
              throw r.errorMessage!;
            } else {
              return r.data;
            }
          },
          shouldContinue: () => _isRunning,
        );
        if (!_isRunning) {
          return;
        }
        if (res.error) {
          Log.error("Download", res.errorMessage!);
          _setError("Error: ${res.errorMessage}");
          return;
        } else {
          _images = {'': res.data};
          _totalCount = _images!['']!.length;
        }
      } else {
        _images = {};
        _totalCount = 0;
        int cpCount = 0;
        int totalCpCount =
            chapters?.length ?? comic!.chapters!.allChapters.length;
        for (var i in comic!.chapters!.allChapters.keys) {
          if (chapters != null && !chapters!.contains(i)) {
            continue;
          }
          if (_images![i] != null) {
            _totalCount += _images![i]!.length;
            continue;
          }
          _message = "Fetching image list ($cpCount/$totalCpCount)...";
          notifyListeners();
          var res = await _runWithRetry(
            () async {
              var r = await source.loadComicPages!(comicId, i);
              if (r.error) {
                throw r.errorMessage!;
              } else {
                return r.data;
              }
            },
            shouldContinue: () => _isRunning,
          );
          if (!_isRunning) {
            return;
          }
          if (res.error) {
            Log.error("Download", res.errorMessage!);
            _setError("Error: ${res.errorMessage}");
            return;
          } else {
            _images![i] = res.data;
            _totalCount += _images![i]!.length;
            cpCount++;
          }
        }
      }
      _message = "$_downloadedCount/$_totalCount";
      notifyListeners();
      await LocalManager().saveCurrentDownloadingTasks();
    }

    while (_chapter < _images!.length) {
      var images = _images![_images!.keys.elementAt(_chapter)]!;
      tasks.clear();
      _existingChapterFiles =
          await _loadExistingFileNames(_chapterSaveDir(_chapter));
      while (_index < images.length) {
        if (!_isRunning) {
          return;
        }
        _scheduleTasks();
        var task = tasks[_index]!;
        await task.wait();
        if (!_isRunning) {
          return;
        }
        if (task.error != null) {
          final errMsg = task.error!;
          _cancelPendingImageTasks();
          tasks.clear();
          if (DownloadRetryPolicy.isTransientError(errMsg) &&
              _cooldownRetries < DownloadRetryPolicy.defaultTaskCooldownRetries) {
            final cooldown =
                DownloadRetryPolicy.cooldownForRound(_cooldownRetries);
            _cooldownRetries++;
            Log.warning(
              "Download",
              "Transient error ($errMsg), cooling down ${cooldown.inSeconds}s "
                  "(round $_cooldownRetries/${DownloadRetryPolicy.defaultTaskCooldownRetries})",
            );
            final shouldContinue = await _waitForCooldown(cooldown);
            if (!shouldContinue) {
              return;
            }
            continue;
          }
          Log.error("Download", errMsg);
          _setError("Error: $errMsg");
          return;
        }
        _cooldownRetries = 0;
        tasks.remove(_index);
        _index++;
        _downloadedCount++;
        _message = "$_downloadedCount/$_totalCount";
        if (_downloadedCount % 5 == 0 || _downloadedCount == _totalCount) {
          LocalManager().syncDownloadService();
        }
        await LocalManager().saveCurrentDownloadingTasks();
      }
      _index = 0;
      _chapter++;
    }

    _isRunning = false;
    _isRetrying = false;
    LocalManager().completeTask(this);
    stopRecorder();
  }

  @override
  void onNextSecond(Timer t) {
    notifyListeners();
    super.onNextSecond(t);
  }

  void _setError(String message) {
    _isRunning = false;
    _isRetrying = false;
    _isError = true;
    _message = message;
    _cancelPendingImageTasks();
    stopRecorder();
    notifyListeners();
    LocalManager().onTaskError(this);
  }

  @override
  int get speed => currentSpeed;

  @override
  String get title => comic?.title ?? comicTitle ?? "Loading...";

  @override
  Map<String, dynamic> toJson() {
    return {
      "type": "ImagesDownloadTask",
      "source": source.key,
      "comicId": comicId,
      "comic": comic?.toJson(),
      "chapters": chapters,
      "path": path,
      "cover": _cover,
      "images": _images,
      "downloadedCount": _downloadedCount,
      "totalCount": _totalCount,
      "index": _index,
      "chapter": _chapter,
    };
  }

  static ImagesDownloadTask? fromJson(Map<String, dynamic> json) {
    if (json["type"] != "ImagesDownloadTask") {
      return null;
    }

    Map<String, List<String>>? images;
    if (json["images"] != null) {
      images = {};
      for (var entry in json["images"].entries) {
        images[entry.key] = List<String>.from(entry.value);
      }
    }

    return ImagesDownloadTask(
      source: ComicSource.find(json["source"])!,
      comicId: json["comicId"],
      comic:
          json["comic"] == null ? null : ComicDetails.fromJson(json["comic"]),
      chapters: ListOrNull.from(json["chapters"]),
    )
      ..path = json["path"]
      .._cover = json["cover"]
      .._images = images
      .._downloadedCount = json["downloadedCount"]
      .._totalCount = json["totalCount"]
      .._index = json["index"]
      .._chapter = json["chapter"];
  }

  @override
  bool get isError => _isError;

  @override
  bool get isPaused => !_isRunning && !_isError;

  @override
  bool get isRetrying => _isRetrying;

  @override
  LocalComic toLocalComic() {
    return LocalComic(
      id: comic!.id,
      title: title,
      subtitle: comic!.subTitle ?? '',
      tags: comic!.tags.entries.expand((e) {
        return e.value.map((v) => "${e.key}:$v");
      }).toList(),
      directory: Directory(path!).name,
      chapters: comic!.chapters,
      cover: File(_cover!.split("file://").last).name,
      comicType: ComicType(source.key.hashCode),
      downloadedChapters: chapters ?? comic?.chapters?.ids.toList() ?? [],
      createdAt: DateTime.now(),
    );
  }

  @override
  bool operator ==(Object other) {
    if (other is ImagesDownloadTask) {
      return other.comicId == comicId && other.source.key == source.key;
    }
    return false;
  }

  @override
  int get hashCode => Object.hash(comicId, source.key);
}

Future<Res<T>> _runWithRetry<T>(
  Future<T> Function() task, {
  int retry = 4,
  bool Function()? shouldContinue,
}) async {
  for (var i = 0; i < retry; i++) {
    if (shouldContinue != null && !shouldContinue()) {
      return Res.error("Cancelled");
    }
    try {
      return Res(await task());
    } catch (e) {
      if (i == retry - 1 || !DownloadRetryPolicy.isTransientError(e)) {
        return Res.error(e.toString());
      }
      final delay = DownloadRetryPolicy.backoffDelay(
        i,
        base: const Duration(seconds: 1),
        maxDelay: const Duration(seconds: 15),
      );
      await Future.delayed(delay);
    }
  }
  throw UnimplementedError();
}

class _ImageDownloadWrapper {
  final ImagesDownloadTask task;

  final String chapter;

  final int index;

  final String image;

  final Directory saveTo;

  final Set<String> existingFiles;

  _ImageDownloadWrapper(
    this.task,
    this.chapter,
    this.image,
    this.saveTo,
    this.index,
    this.existingFiles,
  ) {
    start();
  }

  bool isComplete = false;

  String? error;

  bool isCancelled = false;

  void _completeAll() {
    for (var c in completers) {
      if (!c.isCompleted) {
        c.complete(this);
      }
    }
    completers.clear();
  }

  void cancel() {
    isCancelled = true;
    _completeAll();
  }

  var completers = <Completer<_ImageDownloadWrapper>>[];

  Future<bool> _delayWithCancel(Duration duration) async {
    const step = Duration(milliseconds: 250);
    var elapsed = Duration.zero;
    while (elapsed < duration) {
      if (isCancelled) {
        return false;
      }
      final remain = duration - elapsed;
      final wait = remain < step ? remain : step;
      await Future.delayed(wait);
      elapsed += wait;
    }
    return !isCancelled;
  }

  static const _knownImageExts = ['.webp', '.jpg', '.jpeg', '.png', '.gif', '.avif'];

  Future<bool> _hasValidExistingImage() async {
    for (var ext in _knownImageExts) {
      final fileName = "$index$ext";
      if (!existingFiles.contains(fileName)) {
        continue;
      }
      var candidate = saveTo.joinFile(fileName);
      try {
        List<int> header;
        if (saveTo is AndroidDirectory) {
          final bytes = await candidate.readAsBytes();
          if (bytes.length < 16) continue;
          header = bytes.sublist(0, 16);
        } else {
          final raf = await candidate.open();
          try {
            header = await raf.read(16);
          } finally {
            await raf.close();
          }
          if (header.length < 16) continue;
        }
        var detected = detectFileType(header);
        if (detected.mime.startsWith('image/')) {
          return true;
        }
      } catch (_) {
        continue;
      }
    }
    return false;
  }

  Future<void> _writeImageAtomically(Uint8List bytes, String ext) async {
    var target = saveTo.joinFile("$index$ext");
    if (saveTo is AndroidDirectory) {
      await target.writeAsBytes(bytes);
      return;
    }
    var tmp = saveTo.joinFile("$index$ext.tmp");
    try {
      await tmp.writeAsBytes(bytes, flush: true);
      await tmp.rename(target.path);
    } catch (_) {
      await target.writeAsBytes(bytes, flush: true);
      await tmp.deleteIgnoreError();
    }
  }

  void start() async {
    if (await _hasValidExistingImage()) {
      isComplete = true;
      _completeAll();
      return;
    }
    var attempt = 0;
    while (!isCancelled) {
      int lastBytes = 0;
      try {
        await for (var p in ImageDownloader.loadComicImageUnwrapped(
            image, task.source.key, task.comicId, chapter)) {
          if (isCancelled) {
            _completeAll();
            return;
          }
          task.onData(p.currentBytes - lastBytes);
          lastBytes = p.currentBytes;
          if (p.imageBytes != null) {
            var fileType = detectFileType(p.imageBytes!);
            await _writeImageAtomically(p.imageBytes!, fileType.ext);
            isComplete = true;
            _completeAll();
            return;
          }
        }
        if (isCancelled) {
          _completeAll();
          return;
        }
        throw "Empty image stream";
      } catch (e, s) {
        if (isCancelled) {
          _completeAll();
          return;
        }
        Log.error("Download", e.toString(), s);
        attempt++;
        final maxRetries = DownloadRetryPolicy.isTransientError(e)
            ? DownloadRetryPolicy.defaultImageMaxRetries
            : 1;
        if (attempt <= maxRetries) {
          final delay = DownloadRetryPolicy.backoffDelay(attempt - 1);
          final keepGoing = await _delayWithCancel(delay);
          if (!keepGoing) {
            _completeAll();
            return;
          }
          continue;
        }
        error = e.toString();
        _completeAll();
        return;
      }
    }
    _completeAll();
  }

  Future<_ImageDownloadWrapper> wait() {
    if (isComplete || error != null || isCancelled) {
      return Future.value(this);
    }
    var c = Completer<_ImageDownloadWrapper>();
    completers.add(c);
    return c.future;
  }
}

abstract mixin class _TransferSpeedMixin {
  int _bytesSinceLastSecond = 0;

  int _currentSpeed = 0;

  int get currentSpeed => _currentSpeed;

  Timer? timer;

  void onData(int length) {
    if (timer == null) return;
    if (length < 0) {
      return;
    }
    _bytesSinceLastSecond += length;
  }

  void onNextSecond(Timer t) {
    _currentSpeed = _bytesSinceLastSecond;
    _bytesSinceLastSecond = 0;
  }

  void runRecorder() {
    if (timer != null) {
      timer!.cancel();
    }
    _bytesSinceLastSecond = 0;
    timer = Timer.periodic(const Duration(seconds: 1), onNextSecond);
  }

  void stopRecorder() {
    timer?.cancel();
    timer = null;
    _currentSpeed = 0;
    _bytesSinceLastSecond = 0;
  }
}

class ArchiveDownloadTask extends DownloadTask {
  final String archiveUrl;

  final ComicDetails comic;

  late ComicSource source;

  /// Download comic by archive url
  ///
  /// Currently only support zip file and comics without chapters
  ArchiveDownloadTask(this.archiveUrl, this.comic) {
    source = ComicSource.find(comic.sourceKey)!;
  }

  FileDownloader? _downloader;

  String _message = "Fetching comic info...";

  bool _isRunning = false;

  bool _isError = false;

  void _setError(String message) {
    _isRunning = false;
    _isError = true;
    _message = message;
    notifyListeners();
    Log.error("Download", message);
    LocalManager().onTaskError(this);
  }

  @override
  void cancel() async {
    _isRunning = false;
    await _downloader?.stop();
    if (path != null) {
      Directory(path!).deleteIgnoreError(recursive: true);
    }
    path = null;
    LocalManager().removeTask(this);
  }

  @override
  ComicType get comicType => ComicType(source.key.hashCode);

  @override
  String? get cover => comic.cover;

  @override
  String get id => comic.id;

  @override
  bool get isError => _isError;

  @override
  bool get isPaused => !_isRunning && !_isError;

  @override
  String get message => _message;

  @override
  String get progressText => _expectedBytes == 0
      ? ""
      : "${bytesToReadableString(_currentBytes)}/${bytesToReadableString(_expectedBytes)}";

  int _currentBytes = 0;

  int _expectedBytes = 0;

  int _speed = 0;

  @override
  void pause() {
    _isRunning = false;
    _message = "Paused";
    _downloader?.stop();
    notifyListeners();
  }

  @override
  double get progress =>
      _expectedBytes == 0 ? 0 : _currentBytes / _expectedBytes;

  @override
  void resume() async {
    if (_isRunning) {
      return;
    }
    _isError = false;
    _isRunning = true;
    notifyListeners();
    _message = "Downloading...";

    if (path == null) {
      var dir = await LocalManager().findValidDirectory(
        comic.id,
        comicType,
        comic.title,
      );
      if (!(await dir.exists())) {
        try {
          await dir.create();
        } catch (e) {
          _setError("Error: $e");
          return;
        }
      }
      path = dir.path;
    }

    var archiveFile =
        File(FilePath.join(App.dataPath, "archive_downloading.zip"));

    Log.info("Download", "Downloading $archiveUrl");

    _downloader = FileDownloader(archiveUrl, archiveFile.path);

    bool isDownloaded = false;

    try {
      await for (var status in _downloader!.start()) {
        _currentBytes = status.downloadedBytes;
        _expectedBytes = status.totalBytes;
        _message =
            "${bytesToReadableString(_currentBytes)}/${bytesToReadableString(_expectedBytes)}";
        _speed = status.bytesPerSecond;
        isDownloaded = status.isFinished;
        notifyListeners();
      }
    } catch (e) {
      _setError("Error: $e");
      return;
    }

    if (!_isRunning) {
      return;
    }

    if (!isDownloaded) {
      _setError("Error: Download failed");
      return;
    }

    try {
      await _extractArchive(archiveFile.path, path!);
    } catch (e) {
      _setError("Failed to extract archive: $e");
      return;
    }

    await archiveFile.deleteIgnoreError();

    LocalManager().completeTask(this);
  }

  static Future<void> _extractArchive(String archive, String outDir) async {
    var out = Directory(outDir);
    if (out is AndroidDirectory) {
      // Saf directory can't be accessed by native code.
      var cacheDir = FilePath.join(App.cachePath, "archive_downloading");
      Directory(cacheDir).forceCreateSync();
      await Isolate.run(() {
        ZipFile.openAndExtract(archive, cacheDir);
      });
      await copyDirectoryIsolate(Directory(cacheDir), Directory(outDir));
      await Directory(cacheDir).deleteIgnoreError(recursive: true);
    } else {
      await Isolate.run(() {
        ZipFile.openAndExtract(archive, outDir);
      });
    }
  }

  @override
  int get speed => _speed;

  @override
  String get title => comic.title;

  @override
  Map<String, dynamic> toJson() {
    return {
      "type": "ArchiveDownloadTask",
      "archiveUrl": archiveUrl,
      "comic": comic.toJson(),
      "path": path,
    };
  }

  static ArchiveDownloadTask? fromJson(Map<String, dynamic> json) {
    if (json["type"] != "ArchiveDownloadTask") {
      return null;
    }
    return ArchiveDownloadTask(
      json["archiveUrl"],
      ComicDetails.fromJson(json["comic"]),
    )..path = json["path"];
  }

  String _findCover() {
    var files = Directory(path!).listSync();
    for (var f in files) {
      if (f.name.startsWith('cover')) {
        return f.name;
      }
    }
    files.sort((a, b) {
      return a.name.compareTo(b.name);
    });
    return files.first.name;
  }

  @override
  LocalComic toLocalComic() {
    return LocalComic(
      id: comic.id,
      title: title,
      subtitle: comic.subTitle ?? '',
      tags: comic.tags.entries.expand((e) {
        return e.value.map((v) => "${e.key}:$v");
      }).toList(),
      directory: Directory(path!).name,
      chapters: null,
      cover: _findCover(),
      comicType: ComicType(source.key.hashCode),
      downloadedChapters: [],
      createdAt: DateTime.now(),
    );
  }
}
