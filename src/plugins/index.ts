import { existsSync } from "fs";
import winston from "winston";

import {
  logger,
  createPluginLogger,
  fileTransport,
  logLevels,
} from "../lib/logger";
import * as httpPlugin from "./http";
import * as echoPlugin from "./echo";
import * as fileStorage from "./fileStorage";

import { Plugin, PluginLogger, Plugins } from "../interfaces/interfaces";
import { GeneralConfig16 } from "../interfaces/general";

let pluginLoggers: PluginLogger = {};
let plugins: Plugins = {};

let builtinLoggers: PluginLogger = {};
let builtinPlugins: Plugins = {};

let externalLoggers: PluginLogger = {};
let externalPlugins: Plugins = {};

function loadBuiltinPlugins(builtInPlugins: GeneralConfig16) {
  // http plugin
  if (builtInPlugins.http == true) {
    const httpLogLevel = logLevels["http"] || logLevels.plugins;

    builtinLoggers["http"] = createPluginLogger("http", httpLogLevel);
    builtinPlugins["http"] = httpPlugin.implementation;

    logger.info(
      `Built-in plugin "http" loaded with log level "${httpLogLevel}"`,
    );
  } else {
    logger.debug(`Built-in plugin "http" is disabled`);
  }

  // echo plugin
  if (builtInPlugins.echo == true) {
    const echoLogLevel = logLevels["echo"] || logLevels.plugins;

    builtinLoggers["echo"] = createPluginLogger("echo", echoLogLevel);
    builtinPlugins["echo"] = echoPlugin.implementation;

    logger.info(
      `Built-in plugin "echo" loaded with log level "${echoLogLevel}"`,
    );
  } else {
    logger.debug(`Built-in plugin "echo" is disabled`);
  }

  // file store plugin
  if (builtInPlugins.file == true) {
    const fileLogLevel = logLevels["file"] || logLevels.plugins;

    builtinLoggers["file"] = createPluginLogger("file", fileLogLevel);
    builtinPlugins["file"] = fileStorage.implementation;

    logger.info(
      `Built-in plugin "file" loaded  with log level "${fileLogLevel}"`,
    );
  } else {
    logger.debug(`Built-in plugin "file" is disabled`);
  }
}

async function loadExternalPlugins(pluginsConfig: string[]) {
  const externalLocalPlugins = {} as Plugins;

  const pluginLoadedStatus = await Promise.all(
    pluginsConfig.map(async (plugin) => {
      try {
        if (!existsSync(plugin)) {
          logger.error(`Plugin implementation not found at "${plugin}" `);
          return false;
        }

        const p: Plugin = await import(
          `file:///${plugin}?version="${+Number(new Date())}`
        );

        if (!p.meta) {
          logger.error(
            `Plugin meta property not exported. Loading plugin from ${plugin}`,
          );
          return false;
        }

        if (!p.init) {
          logger.error(
            `Plugin init function not exported or do not exists. Loading plugin from ${plugin}`,
          );
          return false;
        }

        if (!p.implementation) {
          logger.error(
            `Plugin implementation function not exported or do not exists. Loading plugin from ${plugin}`,
          );
          return false;
        }

        if (!p.meta.name) {
          logger.error(
            `Plugin "meta.name" property not defined. Loading plugin from ${plugin}`,
          );
          return false;
        }

        if (externalLocalPlugins[p.meta.name]) {
          logger.error(`Duplicate plugin name: ${p.meta.name}`);
          return false;
        }

        const logLevel = logLevels[p.meta.name] || logLevels.plugins;

        externalLocalPlugins[p.meta.name] = {} as any;
        externalPlugins[p.meta.name] = p.implementation;

        const localLogger = winston.createLogger({
          transports: [new winston.transports.Console(), fileTransport],
          levels: winston.config.syslog.levels,
          level: logLevel,
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.printf(({ timestamp, level, message, service }) => {
              return `${timestamp}\t${level.toUpperCase()}\t${service}\t${message}`;
            }),
          ),
          defaultMeta: {
            service: p.meta.name,
          },
        });

        logger.info(
          `External plugin "${
            p.meta.name
          }" loaded from "${plugin}" with meta ${JSON.stringify(
            p.meta,
          )} and log level "${logLevel}"`,
        );

        externalLoggers[p.meta.name] = localLogger;

        const initResult = await p
          .init(externalLoggers[p.meta.name])
          .then(() => {
            return true;
          })
          .catch((e) => {
            logger.error(
              `Error while init ${p.meta.name} plugin: ${e.message}`,
            );
            return false;
          });

        return initResult;
      } catch (e) {
        logger.error(`Error while loading plugin from ${plugin}`);
        logger.error(e);
        return false;
      }
    }),
  ).then((a) => a.filter((b) => b == false));

  // if at least one external plugin failed to load
  // then the whole operation should be flagged as failed
  if (pluginLoadedStatus.length > 0) return false;

  return true;
}

export async function loadPlugins(
  builtInPlugins: GeneralConfig16,
  pluginsConfig: string[],
) {
  builtinPlugins = {};
  externalPlugins = {};

  // clear the existing logger
  if (pluginLoggers["file"]) pluginLoggers["file"].close();
  if (builtinLoggers["file"]) builtinLoggers["file"].close();
  if (pluginLoggers["echo"]) pluginLoggers["echo"].close();
  if (builtinLoggers["echo"]) builtinLoggers["echo"].close();
  if (pluginLoggers["http"]) pluginLoggers["http"].close();
  if (builtinLoggers["http"]) builtinLoggers["http"].close();

  // clear all existing external plugins loggers
  Object.keys(externalLoggers).map((p) => {
    if (externalLoggers[p]) externalLoggers[p].close();
    if (pluginLoggers[p]) pluginLoggers[p].close();
  });

  builtinLoggers = {};
  externalLoggers = {};

  loadBuiltinPlugins(builtInPlugins);

  if (pluginsConfig && pluginsConfig.length > 0) {
    try {
      const allExternalPluginsLoaded = await loadExternalPlugins(pluginsConfig);
      if (!allExternalPluginsLoaded)
        throw new Error(
          "At least one plugin failed to load. Review the previous log messages",
        );
    } catch (e) {
      throw new Error(e.message);
    }
  }

  plugins = { ...builtinPlugins, ...externalPlugins };
  pluginLoggers = { ...builtinLoggers, ...externalLoggers };

  return { pluginLoggers, plugins };
}
