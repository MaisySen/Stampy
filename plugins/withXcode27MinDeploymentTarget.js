const { withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const MARKER = "# [Stampies] Enforce Xcode 27 minimum deployment target on all Pods";

const RUBY_SNIPPET = `
    ${MARKER}
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        if config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < 15.1
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'
        end
      end
    end
    Dir.glob(File.join(installer.sandbox.root.to_s, 'fmt', 'include', 'fmt', '*.h')).each do |hdr|
      next unless File.file?(hdr)
      content = File.read(hdr)
      patched = content.gsub(/#\\s*define\\s+FMT_USE_CONSTEVAL\\s+1\\b/, '#  define FMT_USE_CONSTEVAL 0')
      if patched != content
        File.chmod(0644, hdr)
        File.write(hdr, patched)
      end
    end
`;

module.exports = function withXcode27MinDeploymentTarget(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const podfilePath = path.join(
        modConfig.modRequest.platformProjectRoot,
        "Podfile",
      );
      if (!fs.existsSync(podfilePath)) {
        return modConfig;
      }
      let podfile = fs.readFileSync(podfilePath, "utf8");
      if (podfile.includes(MARKER)) {
        return modConfig;
      }
      const postInstallRe = /post_install\s+do\s+\|installer\|/;
      if (postInstallRe.test(podfile)) {
        podfile = podfile.replace(postInstallRe, (match) => `${match}\n${RUBY_SNIPPET}`);
      } else {
        podfile += `\npost_install do |installer|\n${RUBY_SNIPPET}\nend\n`;
      }
      fs.writeFileSync(podfilePath, podfile, "utf8");
      return modConfig;
    },
  ]);
};
