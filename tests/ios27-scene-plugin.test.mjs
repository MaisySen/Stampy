import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const plugin = require("../plugins/withIos27SceneDelegate.js");

const SDK53_APP_DELEGATE = `import Expo
import React
import ReactAppDependencyProvider

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    bindReactNativeFactory(factory)

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return super.application(app, open: url, options: options) || RCTLinkingManager.application(app, open: url, options: options)
  }
}
`;

test("withIos27SceneDelegate patches SDK 53 AppDelegate.swift for UIScene lifecycle", () => {
  const out = plugin.patchAppDelegateSwift(SDK53_APP_DELEGATE);
  assert.ok(!out.includes("UIWindow(frame: UIScreen.main.bounds)"), "must remove legacy pre-scene UIWindow");
  assert.ok(out.includes("var savedLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?"), "must store launchOptions");
  assert.ok(out.includes("savedLaunchOptions = launchOptions"), "must capture launchOptions in didFinishLaunching");
  assert.ok(out.includes("configurationForConnecting connectingSceneSession: UISceneSession"), "must return UISceneConfiguration");
  assert.ok(out.includes("public class SceneDelegate: UIResponder, UIWindowSceneDelegate"), "must define SceneDelegate");
  assert.ok(out.includes("let window = UIWindow(windowScene: windowScene)"), "must bind UIWindow to UIWindowScene");
  assert.ok(out.includes("appDelegate.reactNativeFactory?.startReactNative("), "must start React Native inside SceneDelegate");

  // Idempotent on second run
  assert.equal(plugin.patchAppDelegateSwift(out), out);
});
