import fetch from "node-fetch";

import { Callback, NotificationData } from "../interfaces/interfaces";
import { Logger } from "winston";

let pluginLogger: Logger;

export const meta = {
  author: "Informatiqal",
  version: "0.1.0",
  name: "http",
};

export async function implementation(
  c: Callback,
  notification: NotificationData,
) {
  const n = JSON.parse(JSON.stringify(notification));
  delete n.config.callback;

  let headers = { "Content-Type": "application/json" };

  if (c.details.headers) headers = { ...headers, ...c.details.headers };

  if (
    !c.details.method ||
    c.details.method.toLowerCase() == "get" ||
    c.details.method.toLowerCase() == "delete"
  ) {
    return fetch(c.details.url, {
      method: c.details.method.toLowerCase() == "get" ? "get" : "delete",
      headers,
    })
      .then((r) => ({
        status: r.statusText,
        text: r.text(),
      }))
      .then((response) => {
        // remove the callbacks details
        // to avoid sending any sensitive data
        delete n.config.callback;

        pluginLogger.debug(
          JSON.stringify({
            response,
            ...n,
          }),
        );
      })
      .catch((e) => {
        pluginLogger.error(e);
      });
  }

  if (
    c.details.method.toLowerCase() == "post" ||
    c.details.method.toLowerCase() == "put"
  ) {
    return fetch(c.details.url, {
      method: c.details.method,
      body: JSON.stringify({
        data: n.data,
        entities: n.entities,
      }),
      headers,
    })
      .then((r) => ({
        status: r.statusText,
        text: r.text(),
      }))
      .then((response) => {
        // remove the callbacks details
        // to avoid sending any sensitive data
        delete n.config.callback;

        pluginLogger.debug(
          JSON.stringify({
            response,
            ...n,
          }),
        );
      })
      .catch((e) => {
        pluginLogger.error(e);
      });
  }
}

export async function init(logger: Logger) {
  pluginLogger = logger;
}
