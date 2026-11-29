import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:venera/foundation/appdata.dart';
import 'package:venera/foundation/local.dart';
import 'package:venera/network/download.dart';
import 'package:venera/pages/categories_page.dart';
import 'package:venera/pages/downloading_page.dart';
import 'package:venera/pages/search_page.dart';
import 'package:venera/pages/settings/settings_page.dart';
import 'package:venera/utils/translations.dart';

import '../components/components.dart';
import '../foundation/app.dart';
import 'explore_page.dart';
import 'favorites/favorites_page.dart';
import 'home_page.dart';

class MainPage extends StatefulWidget {
  const MainPage({super.key});

  @override
  State<MainPage> createState() => _MainPageState();
}

class _MainPageState extends State<MainPage> {
  late final NaviObserver _observer;

  GlobalKey<NavigatorState>? _navigatorKey;

  final _naviPaneKey = GlobalKey<NaviPaneState>();

  DownloadTask? _observedFirstTask;

  void to(Widget Function() widget, {bool preventDuplicate = false}) async {
    if (preventDuplicate) {
      var page = widget();
      if ("/${page.runtimeType}" == _observer.routes.last.toString()) return;
    }
    _navigatorKey!.currentContext!.to(widget);
  }

  void back() {
    _navigatorKey!.currentContext!.pop();
  }

  void _syncDownloadListener() {
    final currentFirst = LocalManager().downloadingTasks.firstOrNull;
    if (currentFirst != _observedFirstTask) {
      _observedFirstTask?.removeListener(_onDownloadStateChanged);
      _observedFirstTask = currentFirst;
      _observedFirstTask?.addListener(_onDownloadStateChanged);
    }
  }

  void _onDownloadStateChanged() {
    _syncDownloadListener();
    if (mounted) {
      setState(() {});
    }
  }

  void _openDownloadingPage() {
    showPopUpWidget(context, const DownloadingPage());
  }

  @override
  void initState() {
    _observer = NaviObserver();
    _navigatorKey = GlobalKey();
    App.mainNavigatorKey = _navigatorKey;
    index = int.tryParse(appdata.settings['initialPage'].toString()) ?? 0;
    LocalManager().addListener(_onDownloadStateChanged);
    _syncDownloadListener();
    super.initState();
  }

  @override
  void dispose() {
    LocalManager().removeListener(_onDownloadStateChanged);
    _observedFirstTask?.removeListener(_onDownloadStateChanged);
    super.dispose();
  }

  final _pages = [
    const HomePage(),
    const FavoritesPage(
      key: PageStorageKey('favorites'),
    ),
    const ExplorePage(
      key: PageStorageKey('explore'),
    ),
    const CategoriesPage(
      key: PageStorageKey('categories'),
    ),
  ];

  var index = 0;

  @override
  Widget build(BuildContext context) {
    final tasks = LocalManager().downloadingTasks;
    final hasError = tasks.any((t) => t.isError);
    final isRunning = tasks.isNotEmpty && !tasks.first.isPaused && !tasks.first.isError;
    final colorScheme = Theme.of(context).colorScheme;
    final String? downloadBadge = tasks.isEmpty ? null : '${tasks.length}';
    final Color downloadBadgeColor = hasError
        ? colorScheme.error
        : isRunning
            ? colorScheme.primary
            : colorScheme.outline;

    Widget content = NaviPane(
      key: _naviPaneKey,
      initialPage: index,
      observer: _observer,
      navigatorKey: _navigatorKey!,
      paneItems: [
        PaneItemEntry(
          label: 'Home'.tl,
          icon: Icons.home_outlined,
          activeIcon: Icons.home,
        ),
        PaneItemEntry(
          label: 'Favorites'.tl,
          icon: Icons.local_activity_outlined,
          activeIcon: Icons.local_activity,
        ),
        PaneItemEntry(
          label: 'Explore'.tl,
          icon: Icons.explore_outlined,
          activeIcon: Icons.explore,
        ),
        PaneItemEntry(
          label: 'Categories'.tl,
          icon: Icons.category_outlined,
          activeIcon: Icons.category,
        ),
      ],
      onPageChanged: (i) {
        setState(() {
          index = i;
        });
      },
      paneActions: [
        if (index != 0)
          PaneActionEntry(
            icon: Icons.search,
            label: "Search".tl,
            onTap: () {
              to(() => const SearchPage(), preventDuplicate: true);
            },
          ),
        PaneActionEntry(
          icon: hasError
              ? Icons.download_for_offline_outlined
              : Icons.download_outlined,
          label: "Downloading".tl,
          badge: downloadBadge,
          badgeColor: downloadBadgeColor,
          onTap: _openDownloadingPage,
        ),
        PaneActionEntry(
          icon: Icons.settings,
          label: "Settings".tl,
          onTap: () {
            to(() => const SettingsPage(), preventDuplicate: true);
          },
        ),
      ],
      pageBuilder: (index) {
        return _pages[index];
      },
    );

    if (App.isDesktop) {
      content = CallbackShortcuts(
        bindings: <ShortcutActivator, VoidCallback>{
          const SingleActivator(LogicalKeyboardKey.keyK, control: true): () {
            to(() => const SearchPage(), preventDuplicate: true);
          },
          const SingleActivator(LogicalKeyboardKey.keyJ, control: true):
              _openDownloadingPage,
          const SingleActivator(LogicalKeyboardKey.digit1, control: true): () {
            _naviPaneKey.currentState?.updatePage(0);
          },
          const SingleActivator(LogicalKeyboardKey.digit2, control: true): () {
            _naviPaneKey.currentState?.updatePage(1);
          },
          const SingleActivator(LogicalKeyboardKey.digit3, control: true): () {
            _naviPaneKey.currentState?.updatePage(2);
          },
          const SingleActivator(LogicalKeyboardKey.digit4, control: true): () {
            _naviPaneKey.currentState?.updatePage(3);
          },
        },
        child: Focus(
          autofocus: true,
          child: content,
        ),
      );
    }

    return content;
  }
}
