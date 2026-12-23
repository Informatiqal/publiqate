import { parseArgs } from "node:util";
import fs, { existsSync } from "fs";
import path from "path";

import express, { Router } from "express";
import https, { Server } from "https";
import { v4 as uuidv4 } from "uuid";
import { readFileSync } from "fs";
import { QlikRepoApi } from "qlik-repo-api";

import { logger, flushLogs, setDefaultLevel } from "./lib/logger";
import { generalRouter } from "./routes/general";
import { initNotificationsRoutes } from "./routes/notifications";
import { loadPlugins } from "./plugins/index";

import {
  BuiltInPlugins,
  Notification,
  PluginLogger,
  Plugins,
  RepoClients,
} from "./interfaces/interfaces";
import { loadConfig } from "./lib/config";
import { GeneralConfig } from "./interfaces/general";
import * as db from "./lib/store";
import { IncomingMessage, ServerResponse } from "node:http";
import { QlikConfig } from "./interfaces/qlik";

process.setMaxListeners(100);

process.on("uncaughtException", (e) => {
  logger.crit(e.message);
  flushLogs();
  new Promise((resolve) => setTimeout(resolve, 2000)).then(() => {
    process.exit(1);
  });
});

process.on("unhandledRejection", (reason) => {
  logger.crit(reason);
  flushLogs();
  new Promise((resolve) => setTimeout(resolve, 2000)).then(() => {
    process.exit(1);
  });
});

process.on("SIGINT", () => {
  logger.info("SIGINT. Stopping");
  flushLogs();
  new Promise((resolve) => setTimeout(resolve, 2000)).then(() => {
    process.exit(1);
  });
});

process.on("SIGQUIT", () => {
  logger.info("SIGQUIT. Stopping");
  flushLogs();
  new Promise((resolve) => setTimeout(resolve, 2000)).then(() => {
    process.exit(1);
  });
});

process.on("SIGTERM", () => {
  logger.info("SIGTERM. Stopping");
  flushLogs();
  new Promise((resolve) => setTimeout(resolve, 2000)).then(() => {
    process.exit(1);
  });
});

const args = process.argv;
const options = {
  uuid: {
    type: "boolean",
  },
};

const { values } = parseArgs({
  args,
  //@ts-ignore
  options,
  allowPositionals: true,
});

if (values["uuid"]) {
  const id = uuidv4();
  console.log(id);
  process.exit(0);
}

let server: Server<typeof IncomingMessage, typeof ServerResponse>;
const configsFolder = path.join(process.cwd(), ".\\configs");
// let repoClient = {} as { [k: string]: QlikRepoApi.client };
const builtInPlugins: BuiltInPlugins = {
  echo: true,
  http: true,
  file: true,
};
let allowRestart = undefined;

async function prepareRepoClients(qlikEnv: QlikConfig) {
  const repoClient: RepoClients = {};

  qlikEnv.map((q) => {
    if (!existsSync(`${q.certs}\\client.pem`)) {
      logger.error(
        `Certificate not found for ${q.name} at "${q.certs}\\client.pem"`,
      );
      throw new Error("Certificate not found");
    }

    if (!existsSync(`${q.certs}\\client_key.pem`)) {
      logger.error(
        `Certificate key not found for ${q.name} at "${q.certs}\\client_key.pem"`,
      );
      throw new Error("Certificate key not found");
    }

    const cert = readFileSync(`${q.certs}\\client.pem`);
    const key = readFileSync(`${q.certs}\\client_key.pem`);
    let authentication = {
      user_dir: "INTERNAL",
      user_name: "sa_scheduler",
    };
    if (q.userDir && q.userName) {
      authentication = {
        user_dir: q.userDir,
        user_name: q.userName,
      };
    }
    repoClient[q.name] = new QlikRepoApi.client({
      host: q.host,
      port: 4242,
      authentication,
      httpsAgent: new https.Agent({
        rejectUnauthorized: false,
        cert: cert,
        key: key,
      }),
    });

    logger.info(
      `Repo client created for environment "${q.name}" for host "${q.host}"`,
    );
  });

  return repoClient;
}

async function testRepoClients(repoClients: RepoClients) {
  const testResults = await Promise.all(
    Object.keys(repoClients).map(async (r) => {
      const about = await repoClients[r].about.get().catch((e) => {
        logger.error(`Error connecting to "${r}: ${e.message}`);
        return false;
      });

      if (!about.hasOwnProperty("buildVersion")) {
        logger.error(
          `Response received from "${r} but "buildVersion" property was not found`,
        );
        return false;
      }

      logger.info(
        `Connection established to ${r}. Received build version ${about.buildVersion}`,
      );
      return true;
    }),
  ).then((t) => t.filter((t1) => t1 == false));

  if (testResults.length > 0) return false;

  return true;
}

async function createQlikNotifications(
  configGeneral: GeneralConfig,
  notifications: { [k: string]: Notification },
  repoClients: RepoClients,
) {
  const changeTypes = {
    undefined: 0,
    add: 1,
    update: 2,
    delete: 3,
  };

  const notificationTypes = [
    "App",
    "AnalyticConnection",
    "ContentLibrary",
    "DataConnection",
    "Extension",
    "ExecutionResult",
    "ReloadTask",
    "Stream",
    "User",
    "UserSyncTask",
    "SystemRule",
    "Tag",
    "CustomPropertyDefinition",
    "EngineService",
    "OdagService",
    "PrintingService",
    "ProxyService",
    "RepositoryService",
    "SchedulerService",
    "ServerNodeConfiguration",
    "VirtualProxyConfig",
    "DataAlert",
  ];

  const callbackURLProtocol = configGeneral.certs ? "https" : "http";
  const callbackBaseURL = `${callbackURLProtocol}://${configGeneral.uri}:${configGeneral.port}`;

  const r = await Promise.all(
    Object.entries(notifications).map(([id, notification]) => {
      if (!notificationTypes.includes(notification.type)) {
        logger.error(
          `Notification type "${notification.type}" is not valid value`,
        );
        return false;
      }

      if (notification.type != "DataAlert") {
        if (!changeTypes[notification.changeType.toLowerCase()]) {
          logger.error(
            `changeType "${notification.changeType}" is not valid value`,
          );
          return false;
        }
      }

      const notificationData = {
        name: "",
        changetype: "",
        uri: `${callbackBaseURL}/notifications/callback/${id}`,
      };

      if (notification.type != "DataAlert") {
        if (notification.hasOwnProperty("condition"))
          notificationData["condition"] = notification["condition"];

        if (notification.hasOwnProperty("propertyName"))
          notificationData["propertyname"] = notification["propertyName"];

        notificationData.name = notification.type;
        notificationData.changetype =
          changeTypes[notification.changeType.toLowerCase()];
      } else {
        if (!notification.hasOwnProperty("filter")) {
          logger.error(
            `DataAlert notification should have filter property. Notification ID: ${notification.nameOriginal}`,
          );
          return false;
        }

        notificationData.name = "App";
        notificationData.changetype = "2";
      }

      if (notification.filter) notificationData["filter"] = notification.filter;

      return (
        repoClients[notification.environment].notification
          // have to ignore that one. The DataAlert is not valid Repo value
          // its replaced with App above anyway
          //@ts-ignore
          .create(notificationData)
          .then(async (e) => {
            await db.addHandle(id, notification.nameOriginal, e);
            notifications[id]["handle"] = e;
            logger.info(
              `Notification "${notification.nameOriginal}" registered with Qlik handle: ${e}`,
            );
            return true;
          })
          .catch((e) => {
            logger.error(
              `Error while creating notification "${notification.nameOriginal}"`,
            );
            logger.error(`${e.message}`);
            return false;
          })
      );
    }),
  ).then((b) => b.filter((b1) => b1 == false));

  return r.length > 0 ? false : true;
}

async function run(isRestart: boolean) {
  let { configDetails, isConfigValid } = await loadConfig(
    logger,
    configsFolder,
  );
  if (!isConfigValid) {
    if (!isRestart) {
      process.exit(1);
    } else {
      logger.error("Restart aborted. Configs validation has failed");
      return;
    }
  } else {
    logger.info("Config files were read and validated successfully");
  }

  if (allowRestart == undefined) {
    logger.info(
      "allowRestart property not found in the general config. Default it to false",
    );
    allowRestart = configDetails.general.allowRestart;
  }

  let pluginsData = {} as { plugins: Plugins; pluginLoggers: PluginLogger };
  try {
    pluginsData = await loadPlugins(
      {
        ...builtInPlugins,
        ...configDetails.general.builtInPlugins,
      },
      configDetails.general.plugins || [],
    );
  } catch (e) {
    logger.error(e);
    if (!isRestart) {
      process.exit(1);
    } else {
      logger.error("Restart aborted during plugin loading phase");
      return;
    }
  }

  let repoClients = {} as RepoClients;
  try {
    repoClients = await prepareRepoClients(configDetails.qlik);
  } catch (e) {
    if (!isRestart) {
      process.exit(1);
    } else {
      logger.error(
        "Restart aborted during preparation of the repository clients",
      );
      return;
    }
  }

  const testResult = await testRepoClients(repoClients);
  if (!testResult) {
    if (!isRestart) {
      process.exit(1);
    } else {
      logger.error("Restart aborted during repository client test phase");
      return;
    }
  }

  await db.init(configsFolder);
  const notificationsRouter = initNotificationsRoutes(
    configDetails.notificationsObj,
    repoClients,
    configDetails.qlik,
    configDetails.general,
    pluginsData.plugins,
    pluginsData.pluginLoggers,
  );
  logger.info("/notifications routes initialized");

  const createNotificationsResult = await createQlikNotifications(
    configDetails.general,
    configDetails.notificationsObj,
    repoClients,
  );
  if (!createNotificationsResult) {
    if (!isRestart) {
      process.exit(1);
    } else {
      logger.error("Restart aborted during notification creation phase");
    }
  }

  if (server) {
    server.closeIdleConnections();
    server.closeAllConnections();

    server.close(() => {
      logger.info("Web server closed. Re-creating...");
      startWebServer(
        configDetails.general.port,
        isRestart,
        notificationsRouter,
      );
    });
  } else {
    startWebServer(configDetails.general.port, isRestart, notificationsRouter);
  }

  setDefaultLevel(configDetails.general.logLevel);
}

function createApp(notificationsRouter: Router) {
  const appInstance = express();
  appInstance.use(express.urlencoded({ extended: true }));
  appInstance.use(express.json());

  appInstance.use(function (req, _, next) {
    req.headers.origin = req.headers.origin || req.headers.host;
    next();
  });

  appInstance.use("/", generalRouter);
  appInstance.use("/notifications", notificationsRouter);
  appInstance.all(/(.*)/, (_, res) => {
    res.status(404).send();
  });

  return appInstance;
}

function startWebServer(
  port: number,
  isRestart: boolean,
  notificationsRouter: Router,
) {
  const app = createApp(notificationsRouter);

  logger.info("Starting core web server ...");

  // if certs config property exists then start HTTPS server
  // else start HTTP server
  //   if (configAll.general.certs) {
  //     const privateKey = fs.readFileSync(
  //       `${configAll.general.certs}/key.pem`,
  //       "utf8",
  //     );
  //     const certificate = fs.readFileSync(
  //       `${configAll.general.certs}/cert.pem`,
  //       "utf8",
  //     );
  //     server = https.createServer(
  //       {
  //         key: privateKey,
  //         cert: certificate,
  //       },
  //       app,
  //     );
  //
  //     logger.debug(`Certificates loaded from ${configAll.general.certs}`);
  //
  //     server.listen(port, () => {
  //       logger.info(`Core web server is running on port ${port} -> HTTPS`);
  //     });
  //   } else {
  //     //@ts-ignore
  //     server = app.listen(port, () => {
  //       logger.info(`Core web server is running on port ${port}`);
  //     });
  //   }

  //@ts-ignore
  server = app.listen(port, () => {
    logger.info(`Core web server is running on port ${port}`);
    if (!isRestart) {
      logger.info("Startup process completed");
    } else {
      logger.info("Restart completed");
    }
  });
}

run(false).then(() => {
  let debounceTimer: NodeJS.Timeout = null;

  if (allowRestart == true) {
    fs.watch(
      configsFolder,
      {
        recursive: false,
      },
      (eventType, fileName) => {
        if (!fileName) return;
        const configNames = ["general.yaml", "notifications.yaml", "qlik.yaml"];

        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          if (eventType == "change") {
            if (configNames.includes(fileName)) {
              logger.info(`Detected config change - ${fileName}`);
              run(true);
            }
          }
        }, 100);
      },
    );

    logger.info(
      `Started watching "${configsFolder}" folder for config files changes`,
    );
  } else {
    logger.info(
      `On-the-fly restart functionality is disabled. Changes in config files wont have an effect until manual restart`,
    );
  }
});
