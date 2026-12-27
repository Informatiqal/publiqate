import { Callback, NotificationData } from "../interfaces/interfaces";
import winston from "winston";

let pluginLogger: winston.Logger;

export const meta = {
  author: "Informatiqal",
  version: "0.1.0",
  name: "echo",
};

export async function implementation(
  c: Callback,
  notification: NotificationData,
) {
  try {
    const n = JSON.parse(JSON.stringify(notification));
    delete n.config.callback;
    delete n.config.callback;

    pluginLogger.info(JSON.stringify(n));
  } catch (e) {
    pluginLogger.error(e.message);
  }
}

export async function init(logger: winston.Logger) {
  pluginLogger = logger;
}
