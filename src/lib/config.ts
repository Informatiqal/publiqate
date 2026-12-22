import { varLoader } from "@informatiqal/variables-loader";
import fs, { existsSync } from "fs";
import { load as yamlLoad } from "js-yaml";
import ajvErrors from "ajv-errors";
import Ajv, { ValidateFunction } from "ajv";

import { Config, Notifications } from "../interfaces/interfaces";
import { Logger } from "winston";
import { QlikConfig } from "../interfaces/qlik";
import { GeneralConfig, GeneralConfig31 } from "../interfaces/general";

let logger = {} as Logger;

const ajv = new Ajv({
  allErrors: true,
  strict: true,
  strictRequired: true,
  allowUnionTypes: true,
});

ajvErrors(ajv);
// let isConfigValid = true;

export async function loadConfig(
  log: Logger,
  configsFolder: string,
): Promise<{ isConfigValid: boolean; configDetails: Config }> {
  logger = log;
  let isConfigValid = true;

  if (!existsSync(configsFolder)) {
    logger.crit(`Config folder not found: ${configsFolder}`);
    return { isConfigValid: false, configDetails: {} as Config };
  }

  isConfigValid = checkConfigFilesArePresent(configsFolder);
  if (!isConfigValid) return { isConfigValid, configDetails: {} as Config };

  const configs = await readAndParseConfigs(configsFolder);
  if (!configs.qlik && !configs.general && !configs.notifications)
    return { isConfigValid: false, configDetails: {} as Config };

  isConfigValid = checkMissingEnvironment(
    configs.qlik.config,
    configs.notifications.config,
  );
  if (!isConfigValid) return { isConfigValid, configDetails: {} as Config };

  configs.notifications.config = setNotificationsDefaultOptions(
    configs.notifications.config,
    {
      ...{
        disableCors: true,
        getEntityDetails: true,
        whitelist: [],
      },
      ...configs.general.config.notifications,
    },
  );

  if (!configs.general.config.hasOwnProperty("allowRestart"))
    configs.general.config["allowRestart"] = false;

  isConfigValid = checkDuplicateNotificationNames(configs.notifications.config);
  if (!isConfigValid) return { isConfigValid, configDetails: {} as Config };

  configs.notifications.config = removeDisabledNotifications(
    configs.notifications.config,
  );

  // once the duplicates are removed (if any) set the raw config with the existing config
  configs.notifications.configRaw = JSON.stringify(
    configs.notifications.config,
  );

  if (configs.notifications.config.length == 0)
    logger.warning("0 active notifications");

  let fullRawConfig = JSON.stringify({
    general: configs.general.config,
    qlik: configs.qlik.config,
    notifications: configs.notifications.config,
  });

  // fullRawConfig = replaceSpecialVariables(fullRawConfig);
  let finalConfig = {} as Config;

  if (configs.general.config.vars) {
    let varsFiles: string[] = [];

    if (!Array.isArray(configs.general.config.vars)) {
      varsFiles.push(configs.general.config.vars);
    } else {
      varsFiles = configs.general.config.vars;
    }

    isConfigValid = checkVariablesFilesExists(varsFiles);
    if (!isConfigValid) return { isConfigValid, configDetails: {} as Config };

    const replacedContent = replaceConfigVariables(fullRawConfig, varsFiles);
    if (!replacedContent)
      return { isConfigValid: false, configDetails: {} as Config };

    fullRawConfig = replacedContent;
  }

  finalConfig = JSON.parse(fullRawConfig);
  const n = {};
  finalConfig.notifications.map((notification) => {
    n[notification.name] = notification;
  });
  finalConfig.notificationsObj = n;

  return { isConfigValid, configDetails: finalConfig };
}

function checkConfigFilesArePresent(configsFolder: string) {
  if (!fs.existsSync(`${configsFolder}\\general.yaml`)) {
    logger.error(`${configsFolder}\\general.yaml not found`);
    return false;
  }

  if (!fs.existsSync(`${configsFolder}\\qlik.yaml`)) {
    logger.error(`${configsFolder}\\qlik.yaml not found`);
    return false;
  }

  if (!fs.existsSync(`${configsFolder}\\notifications.yaml`)) {
    logger.error(`${configsFolder}\\notifications.yaml not found`);
    return false;
  }

  return true;
}

export async function readAndParseConfigs(configsFolder: string) {
  //TODO: allow notifications to be specified in multiple files
  // const notificationsFiles = fs.readdirSync(".\\configs").filter((f) => {
  //   const a = new RegExp(/^notifications(.*).yaml/gi);
  //   return a.test(f);
  // });

  // if (notificationsFiles.length == 0) {
  //   isConfigValid = false;
  //   logger.error("No notifications files were found in configs folder");
  // }

  const [general, qlik, notifications] = await Promise.all([
    loadConfigFile<GeneralConfig>("general", configsFolder),
    loadConfigFile<QlikConfig>("qlik", configsFolder),
    loadConfigFile<Notifications>("notifications", configsFolder),
  ]);

  if (!general.valid || !qlik.valid || !notifications.valid) {
    return { general: undefined, qlik: undefined, notifications: undefined };
  }

  notifications.config = notifications.config.map((n) => {
    n.nameOriginal = n.name;
    n.name = Buffer.from(n.name).toString("base64url");

    return n;
  });

  notifications.configRaw = JSON.stringify(notifications.config);

  return {
    general,
    qlik,
    notifications,
  };
}

async function loadConfigFile<T>(
  configType: string,
  configsFolder: string,
): Promise<{
  config: T;
  configRaw: string;
  valid: boolean;
}> {
  const configRaw = fs
    .readFileSync(`${configsFolder}/${configType}.yaml`)
    .toString();
  const config = yamlLoad(configRaw) as T;
  const configSchema = JSON.parse(
    fs.readFileSync(`./schemas/${configType}.json`).toString(),
  );

  const validate: ValidateFunction<unknown> = ajv.compile(configSchema);
  const valid = validate(config);
  if (!valid) {
    const validationErrorsString = validate.errors
      .map((e) => e.message)
      .join(", ");
    logger.error(
      `Schema validation error(s) for "${configType}" config: ${validationErrorsString}`,
    );
  }

  return { config, configRaw, valid };
}

function setNotificationsDefaultOptions(
  notificationConfig: Notifications,
  globalOptions: GeneralConfig31,
) {
  const defaultNotificationOptions = {
    ...{
      getEntityDetails: true,
      disableCors: true,
      enabled: true,
      whitelist: [],
    },
  };

  const notifications = notificationConfig.map((n) => {
    n.options = {
      ...defaultNotificationOptions,
      ...globalOptions,
      ...(n.options || {}),
    };

    return n;
  });

  return notifications;
}

function replaceVariables(
  text: string,
  vars: { [x: string]: string | number | boolean },
) {
  Object.entries(vars).forEach(([varName, varValue]) => {
    try {
      const v = "\\$\\{" + varName + "\\}";
      const re = new RegExp(v, "g");

      text = text.replace(re, varValue.toString());
    } catch (e) {
      throw new Error(e.message);
    }
  });

  return text;
}

// check for missing Qlik environments - specified in notifications but not found in qlik config
function checkMissingEnvironment(
  qlikConfig: QlikConfig,
  notificationsConfig: Notifications,
) {
  const qlikEnv = qlikConfig.map((q) => q.name);
  const notificationEnv = [
    ...new Set(notificationsConfig.map((n) => n.environment)),
  ];

  const missingEnv = notificationEnv
    .map((b1) => (qlikEnv.includes(b1) ? true : b1))
    .filter((b1) => b1 != true);

  if (missingEnv.length > 0) {
    logger.error(
      `Defined Qlik environment(s) are missing: ${missingEnv.join(", ")}`,
    );

    return false;
  }

  return true;
}

// duplicated notifications IDs are not allowed
function checkDuplicateNotificationNames(notificationsConfig: Notifications) {
  const result = notificationsConfig
    .map((n) => n.name)
    .reduce((obj: { [k: string]: number }, notificationId) => {
      obj[notificationId] = obj[notificationId] ? obj[notificationId] + 1 : 1;

      return obj;
    }, {});

  let duplicateId = [];

  Object.entries(result).map(([key, value]) => {
    if (value > 1) duplicateId.push(Buffer.from(key, "base64url").toString());
  });

  if (duplicateId.length > 0) {
    logger.error(
      `Found duplicated notification names: ${duplicateId.join(", ")}`,
    );
    return false;
  }

  return true;
}

// remove disabled notifications and callbacks
function removeDisabledNotifications(notificationsConfig: Notifications) {
  let notifications = notificationsConfig.filter(
    (n) => n.options && n.options.enabled == true,
  );

  notifications = notifications.map((n) => {
    if (n.callbacks) {
      n.callbacks = n.callbacks.filter(
        (c) => !c.hasOwnProperty("enabled") || c.enabled == true,
      );
      return n;
    }
  });

  notifications = notifications.filter((n) => n != undefined);

  //log notifications that will not be used (removed)
  try {
    [...new Set(notifications.filter((n) => n.callbacks.length == 0))].map(
      (n) =>
        logger.warning(
          `Notification "${n.name}" wont be used because all its callbacks are disabled or dont have callbacks defined`,
        ),
    );
  } catch (e) {}

  // if there is not active callbacks then remove the notification
  notifications = notifications.filter((n) => n.callbacks.length > 0);

  return notifications;
}

function replaceConfigVariables(fullRawConfig: string, varsFiles: string[]) {
  let finalConfig = {} as Config;

  // get the variables from the config
  const configVariables = fullRawConfig
    .match(/(?<!\$)(\${)(.*?)(?=})/g)
    .map((v) => v.substring(2));

  let varValues = {};
  let varMissing = [];

  // load all variable files
  varsFiles.map((v) => {
    const a = varLoader({
      sources: {
        file: v,
      },
      ignore: ["TODAY", "GUID", "NOW", "NOW_SPLIT", "RANDOM"],
      variables: configVariables,
    });

    varValues = { ...varValues, ...a.values };
    Object.keys(a.values).map((v) => {
      if (varMissing.includes(v)) {
        const index = varMissing.findIndex((e) => e == v);
        if (index > -1) varMissing.splice(index, 1);
      }
    });
  });

  if (varMissing.length > 0) {
    logger.error(
      `Missing variable(s) value: ${varMissing.map((v) => v).join(", ")}`,
    );

    return false;
  }

  fullRawConfig = replaceVariables(fullRawConfig, varValues)
    .replace(/\\\\/g, "/")
    .replace(/\\/g, "/");

  return fullRawConfig;
}

function checkVariablesFilesExists(varsFiles: string[]) {
  // check if the variables file(s) exists before processing
  const varsFilesExistsCheck = varsFiles
    .map((v) => {
      if (!fs.existsSync(v)) {
        const index = varsFiles.findIndex((e) => e == v);
        if (index > -1) varsFiles.splice(index, 1);
        logger.error(`Variables files defined but do not exists: ${v}`);

        return false;
      }

      return true;
    })
    .filter((v) => v == false);

  // if at least one of the variables file is missing then we have to exit
  if (varsFilesExistsCheck.length > 0) return false;

  return true;
}
