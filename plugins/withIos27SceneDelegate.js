const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

const SCENE_MARKER = "// [Stampies] iOS 27 UIScene lifecycle support";

const SCENE_DELEGATE_SWIFT = `
${SCENE_MARKER}
public class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  public var window: UIWindow?

  public func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else {
      return
    }
    let window = UIWindow(windowScene: windowScene)
    self.window = window

    if let appDelegate = UIApplication.shared.delegate as? AppDelegate {
      appDelegate.window = window
      appDelegate.reactNativeFactory?.startReactNative(
        withModuleName: "main",
        in: window,
        launchOptions: appDelegate.savedLaunchOptions
      )
    }

    window.makeKeyAndVisible()

    if let urlContext = connectionOptions.urlContexts.first {
      _ = RCTLinkingManager.application(
        UIApplication.shared,
        open: urlContext.url,
        options: [:]
      )
    }
    if let userActivity = connectionOptions.userActivities.first {
      _ = RCTLinkingManager.application(
        UIApplication.shared,
        continue: userActivity,
        restorationHandler: { _ in }
      )
    }
  }

  public func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let url = URLContexts.first?.url else {
      return
    }
    if let appDelegate = UIApplication.shared.delegate as? AppDelegate {
      _ = appDelegate.application(UIApplication.shared, open: url, options: [:])
    } else {
      _ = RCTLinkingManager.application(UIApplication.shared, open: url, options: [:])
    }
  }

  public func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    if let appDelegate = UIApplication.shared.delegate as? AppDelegate {
      _ = appDelegate.application(
        UIApplication.shared,
        continue: userActivity,
        restorationHandler: { _ in }
      )
    } else {
      _ = RCTLinkingManager.application(
        UIApplication.shared,
        continue: userActivity,
        restorationHandler: { _ in }
      )
    }
  }
}
`;

function patchAppDelegateSwift(contents) {
  if (contents.includes(SCENE_MARKER)) {
    return contents;
  }

  let updated = contents;

  // 1. Add savedLaunchOptions property to AppDelegate
  const factoryPropRe = /var\s+reactNativeFactory:\s+RCTReactNativeFactory\?/;
  if (!factoryPropRe.test(updated)) {
    throw new Error("withIos27SceneDelegate: could not find reactNativeFactory property in AppDelegate.swift");
  }
  updated = updated.replace(
    factoryPropRe,
    (match) => `${match}\n  var savedLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?`,
  );

  // 2. Replace legacy UIWindow + startReactNative block inside didFinishLaunchingWithOptions
  const legacyWindowRe =
    /#if os\(iOS\) \|\| os\(tvOS\)[\s\S]*?factory\.startReactNative\([\s\S]*?\)[\s\S]*?#endif/;
  if (!legacyWindowRe.test(updated)) {
    throw new Error("withIos27SceneDelegate: could not find legacy UIWindow/startReactNative block in AppDelegate.swift");
  }
  updated = updated.replace(
    legacyWindowRe,
    `#if os(iOS) || os(tvOS)\n    savedLaunchOptions = launchOptions\n#endif`,
  );

  // 3. Add configurationForConnecting to AppDelegate right before Linking API
  const linkingMarker = "// Linking API";
  const sceneConfigMethod = `  // UIScene lifecycle configuration (required for iOS 27 SDK)
  public func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(
      name: "Default Configuration",
      sessionRole: connectingSceneSession.role
    )
    config.delegateClass = SceneDelegate.self
    return config
  }

  ${linkingMarker}`;
  if (updated.includes(linkingMarker)) {
    updated = updated.replace(linkingMarker, sceneConfigMethod);
  }

  // 4. Append SceneDelegate class into AppDelegate.swift (same Swift module, no pbxproj edits needed)
  updated = `${updated.trimEnd()}\n\n${SCENE_DELEGATE_SWIFT.trimStart()}`;

  return updated;
}

function withIos27SceneDelegate(config) {
  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    };
    return modConfig;
  });

  config = withAppDelegate(config, (modConfig) => {
    if (modConfig.modResults.language !== "swift") {
      throw new Error(
        `withIos27SceneDelegate: expected Swift AppDelegate, got ${modConfig.modResults.language}`,
      );
    }
    modConfig.modResults.contents = patchAppDelegateSwift(
      modConfig.modResults.contents,
    );
    return modConfig;
  });

  return config;
}

module.exports = withIos27SceneDelegate;
module.exports.patchAppDelegateSwift = patchAppDelegateSwift;
