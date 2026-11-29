import 'package:flutter/material.dart';
import 'package:venera/components/components.dart';
import 'package:venera/foundation/app.dart';
import 'package:venera/foundation/image_provider/cached_image.dart';
import 'package:venera/foundation/local.dart';
import 'package:venera/network/download.dart';
import 'package:venera/utils/io.dart';
import 'package:venera/utils/translations.dart';

class DownloadingPage extends StatefulWidget {
  const DownloadingPage({super.key});

  @override
  State<DownloadingPage> createState() => _DownloadingPageState();
}

class _DownloadingPageState extends State<DownloadingPage> {
  DownloadTask? firstTask;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    firstTask = LocalManager().downloadingTasks.firstOrNull;
    firstTask?.addListener(update);
  }

  @override
  void initState() {
    LocalManager().addListener(update);
    super.initState();
  }

  @override
  void dispose() {
    LocalManager().removeListener(update);
    firstTask?.removeListener(update);
    super.dispose();
  }

  void update() {
    var currentFirstTask = LocalManager().downloadingTasks.firstOrNull;
    if (currentFirstTask != firstTask) {
      firstTask?.removeListener(update);
      firstTask = currentFirstTask;
      firstTask?.addListener(update);
    }
    if (mounted) {
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final tasks = LocalManager().downloadingTasks;
    return PopUpWidgetScaffold(
      title: "Downloading".tl,
      body: tasks.isEmpty
          ? Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    Icons.download_done_rounded,
                    size: 48,
                    color: context.colorScheme.outline,
                  ),
                  const SizedBox(height: 12),
                  Text(
                    "No Downloading Tasks".tl,
                    style: ts.s14.withColor(context.colorScheme.outline),
                  ),
                ],
              ),
            )
          : ListView.builder(
              padding: const EdgeInsets.only(bottom: 12),
              itemCount: tasks.length + 1,
              itemBuilder: (BuildContext context, int i) {
                if (i == 0) {
                  return buildTop();
                }
                i--;
                return _DownloadTaskTile(
                  key: ValueKey(tasks[i]),
                  task: tasks[i],
                  isFirst: i == 0,
                );
              },
            ),
    );
  }

  Widget buildTop() {
    final tasks = LocalManager().downloadingTasks;
    final first = tasks.firstOrNull;
    final speed = first?.speed ?? 0;
    final failedCount = tasks.where((t) => t.isError).length;
    final hasFailedTasks = failedCount > 0;
    return Container(
      height: 52,
      decoration: BoxDecoration(
        border: Border(
          bottom: BorderSide(
            color: context.colorScheme.outlineVariant,
            width: 0.6,
          ),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Row(
              children: [
                Flexible(
                  child: first?.isError == true
                      ? Text(
                          "Error".tl,
                          style: ts.s16.bold.withColor(context.colorScheme.error),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        )
                      : first?.isRetrying == true
                          ? Text(
                              "Retrying...".tl,
                              style: ts.s16.bold
                                  .withColor(context.colorScheme.primary),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            )
                          : first?.isPaused == true
                              ? Text(
                                  "Paused".tl,
                                  style: ts.s16.bold,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                )
                              : Text(
                                  "${bytesToReadableString(speed)}/s",
                                  style: ts.s16.bold,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                ),
                const SizedBox(width: 8),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  decoration: BoxDecoration(
                    color: context.colorScheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    "@a Tasks".tlParams({'a': tasks.length}),
                    style: ts.s12,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          if (hasFailedTasks && first?.isError != true)
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: Tooltip(
                message: "${"Retry".tl} ($failedCount)",
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    minimumSize: const Size(0, 34),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.refresh, size: 16),
                      const SizedBox(width: 4),
                      Text("$failedCount"),
                    ],
                  ),
                  onPressed: () {
                    LocalManager().retryFailedTasks();
                  },
                ),
              ),
            ),
          if (first?.isError == true)
            FilledButton.tonal(
              style: FilledButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                minimumSize: const Size(0, 34),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.refresh, size: 16),
                  const SizedBox(width: 4),
                  Text("Retry".tl),
                ],
              ),
              onPressed: () {
                first!.resume();
              },
            )
          else if (first?.isPaused == true)
            FilledButton.tonal(
              style: FilledButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                minimumSize: const Size(0, 34),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.play_arrow, size: 16),
                  const SizedBox(width: 4),
                  Text("Start".tl),
                ],
              ),
              onPressed: () {
                first!.resume();
              },
            )
          else if (first != null)
            OutlinedButton(
              style: OutlinedButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                minimumSize: const Size(0, 34),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.pause, size: 16),
                  const SizedBox(width: 4),
                  Text("Pause".tl),
                ],
              ),
              onPressed: () {
                first.pause();
              },
            ),
        ],
      ).paddingHorizontal(16),
    );
  }
}

class _DownloadTaskTile extends StatefulWidget {
  const _DownloadTaskTile({
    required this.task,
    required this.isFirst,
    super.key,
  });

  final DownloadTask task;

  final bool isFirst;

  @override
  State<_DownloadTaskTile> createState() => _DownloadTaskTileState();
}

class _DownloadTaskTileState extends State<_DownloadTaskTile> {
  late DownloadTask task;

  @override
  void initState() {
    task = widget.task;
    task.addListener(update);
    super.initState();
  }

  @override
  void dispose() {
    task.removeListener(update);
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant _DownloadTaskTile oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.task != widget.task) {
      task.removeListener(update);
      task = widget.task;
      task.addListener(update);
    }
  }

  void update() {
    if (mounted) {
      setState(() {});
    }
  }

  (String, Color, Color) _statusBadge(BuildContext context) {
    final cs = context.colorScheme;
    if (task.isError) {
      return ("Error".tl, cs.errorContainer, cs.onErrorContainer);
    }
    if (task.isRetrying) {
      return ("Retrying...".tl, cs.tertiaryContainer, cs.onTertiaryContainer);
    }
    if (!task.isPaused) {
      return ("Downloading".tl, cs.primaryContainer, cs.onPrimaryContainer);
    }
    if (!widget.isFirst) {
      return ("Queued".tl, cs.surfaceContainerHighest, cs.onSurfaceVariant);
    }
    return ("Paused".tl, cs.surfaceContainerHighest, cs.onSurfaceVariant);
  }

  String _buildDetailLine() {
    final pct = (task.progress.clamp(0.0, 1.0) * 100).toStringAsFixed(1);
    final counter = task.progressText;
    if (task.isError) {
      return counter.isNotEmpty
          ? "$counter ($pct%) - ${task.message}"
          : task.message;
    }
    if (task.isRetrying) {
      return task.message;
    }
    if (!task.isPaused) {
      if (counter.isNotEmpty && task.message == counter) {
        return "$counter ($pct%)";
      }
      return counter.isNotEmpty ? "${task.message} ($pct%)" : task.message;
    }
    if (counter.isNotEmpty) {
      return "$counter ($pct%)";
    }
    return widget.isFirst ? "Paused".tl : "Queued".tl;
  }

  @override
  Widget build(BuildContext context) {
    final cs = context.colorScheme;
    final (badgeLabel, badgeBg, badgeFg) = _statusBadge(context);
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      padding: const EdgeInsets.all(10),
      height: 128,
      decoration: BoxDecoration(
        color: cs.surfaceContainerLow,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: task.isError
              ? cs.error.toOpacity(0.45)
              : cs.outlineVariant.toOpacity(0.55),
          width: 0.8,
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 76,
            height: double.infinity,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(8),
              color: cs.primaryContainer,
            ),
            clipBehavior: Clip.antiAlias,
            child: task.cover == null
                ? Icon(Icons.image_outlined, color: cs.onPrimaryContainer)
                : Image(
                    image: CachedImageProvider(task.cover!),
                    filterQuality: FilterQuality.medium,
                    fit: BoxFit.cover,
                  ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Text(
                        task.title,
                        style: Theme.of(context).textTheme.bodyMedium?.bold,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    const SizedBox(width: 4),
                    if (task.isError)
                      Tooltip(
                        message: "Retry".tl,
                        child: IconButton(
                          visualDensity: VisualDensity.compact,
                          iconSize: 18,
                          icon: const Icon(Icons.refresh),
                          onPressed: () {
                            LocalManager().moveToFirst(task);
                            task.resume();
                          },
                        ),
                      ),
                    if (!widget.isFirst)
                      Tooltip(
                        message: "Move To First".tl,
                        child: IconButton(
                          visualDensity: VisualDensity.compact,
                          iconSize: 18,
                          icon: const Icon(Icons.vertical_align_top),
                          onPressed: () {
                            LocalManager().moveToFirst(task);
                          },
                        ),
                      ),
                    Tooltip(
                      message: "Cancel".tl,
                      child: IconButton(
                        visualDensity: VisualDensity.compact,
                        iconSize: 18,
                        icon: const Icon(Icons.close),
                        onPressed: () {
                          task.cancel();
                        },
                      ),
                    ),
                  ],
                ),
                const Spacer(),
                Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: badgeBg,
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        badgeLabel,
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: badgeFg,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _buildDetailLine(),
                        style: task.isError
                            ? ts.s12.withColor(cs.error)
                            : ts.s12.withColor(cs.onSurfaceVariant),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    minHeight: 5,
                    value: task.progress.clamp(0.0, 1.0),
                    color: task.isError ? cs.error : null,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
