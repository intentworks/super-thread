const { signAsync } = require("@electron/osx-sign");

module.exports = async options => {
  await signAsync({
    ...options,
    identity: "-",
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: file => ({
      ...options.optionsForFile(file),
      timestamp: "none"
    })
  });
};
