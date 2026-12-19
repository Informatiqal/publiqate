import express, { Request, Response } from "express";

const generalRouter = express.Router();

generalRouter.get("/health", (_: Request, res: Response) => {
  res.status(200).send();
});

generalRouter.get("/about", (_: Request, res: Response) => {
  res.setHeader("content-type", "application/json");
  res.status(200).send(
    JSON.stringify({
      name: "__NAME",
      version: "__VERSION",
      description: "__DESCRIPTION",
    }),
  );
});

export { generalRouter };
