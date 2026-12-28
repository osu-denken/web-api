import { Env } from "./util/types";
import { HttpError } from "./util/HttpError";
import { UserController } from "./control/UserController";
import { IController } from "./control/IController";
import { FirebaseService } from "./util/service/firebase";
import { GitHubService } from "./util/service/github";
import { InviteController } from "./control/InviteController";
import { BlogController } from "./control/BlogController";
import { PortalController } from "./control/PortalController";
import { PingController } from "./control/PingController";
import { MemberRepository } from "./util/service/members-d1";
import { MemberController } from "./control/MemberController";
import { ImageController } from "./control/ImageController";
import { SwitchBotService } from "./util/service/swbot";
import { SwitchBotController } from "./control/SwitchBotController";
import { TerminalController } from "./control/TerminalController";
import { PrivatePostRepository } from "./util/service/private-posts-d1";
import { PrivatePostController } from "./control/PrivatePostController";
import { SitePageController } from "./control/SitePageController";
import { LogController } from "./control/LogController";
import { GitHubController } from "./control/GitHubController";
import { AccountRepository } from "./util/service/accounts-d1";
import { AccountController } from "./control/AccountController";
import { OAuthController } from "./control/OAuthController";
import { CentralKansukeController } from "./control/CentralKansukeController";
import { KnowledgeController } from "./control/KnowledgeController";

type ControllerFactory = (path: string[]) => IController;

const routes: Record<string, ControllerFactory> = {
  "ping" : (path) => new PingController(path),
  "user": (path) => new UserController(path),
  "blog": (path) => new BlogController(path),
  "invite": (path) => new InviteController(path),
  "image": (path) => new ImageController(path),
  "portal": (path) => new PortalController(path),
  "discord": (path) => new PortalController(path),
  "github": (path) => new GitHubController(path),
  "switchbot": (path) => new SwitchBotController(path),
  "members": (path) => new MemberController(path),
  "accounts": (path) => new AccountController(path),
  "oauth": (path) => new OAuthController(path),
  "terminal": (path) => new TerminalController(path),
  "private-posts": (path) => new PrivatePostController(path),
  "site-pages": (path) => new SitePageController(path),
  "logs": (path) => new LogController(path),
  "v1/terminal": (path) => new TerminalController(path),
  "v1/ping" : (path) => new PingController(path),
  "v1/user": (path) => new UserController(path),
  "v1/oauth": (path) => new OAuthController(path),
  "v1/central-kansuke": (path) => new CentralKansukeController(path),
  "v1/knowledge": (path) => new KnowledgeController(path),
  "v1/blog": (path) => new BlogController(path),
  "v1/invite": (path) => new InviteController(path),
  "v1/image": (path) => new ImageController(path),
  "v1/portal": (path) => new PortalController(path),
  "v2/blog": (path) => new BlogController(path),
  "v3/blog": (path) => new BlogController(path),
  "v3/image": (path) => new ImageController(path),
  "v1/switchbot": (path) => new SwitchBotController(path),
};

export default {
	async fetch(request: Request, env: Env, ctx: any): Promise<Response> {
		const url = new URL(request.url);
		const pathname: string = url.pathname;

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: {
				"Access-Control-Allow-Origin": "*",
				"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
				"Access-Control-Allow-Headers": "Content-Type, Authorization, page, x-blog-target",
			}});
		}

		const path = pathname.split("/").filter(Boolean);

		let controller: IController | null = null;

		let base = path[0];
		if (path[0] === "v1" || path[0] === "v2" || path[0] === "v3") { // v1 / v2 / v3 がある場合
			base = `${path[0]}/${path[1]}`;
		}

		const factory = routes[base];
		if (factory) {
			controller = factory(path);
		}

		let authorization = request.headers.get("Authorization") ?? null;

		try {
			// if (!env.GITHUB_TOKEN) throw new HttpError(500, "INTERNAL_SERVER_ERROR", "GITHUB_TOKEN is not set");
			if (!env.FIREBASE_API_KEY) throw new HttpError(500, "INTERNAL_SERVER_ERROR", "FIREBASE_API_KEY is not set");
			if (!env.DB) throw new HttpError(500, "INTERNAL_SERVER_ERROR", "DB is not bound");

			const github = new GitHubService(env.GITHUB_TOKEN);
			const firebase = new FirebaseService(env.FIREBASE_API_KEY);
			const members = new MemberRepository(env.DB);
			const accounts = new AccountRepository(env.DB);
			const switchbot = new SwitchBotService(env.SWBOT_TOKEN, env.SWBOT_CLIENT_SECRET);
			const privatePosts = new PrivatePostRepository(env.DB);
			
			if (pathname === "/") return new Response("Welcome to osu-denken web-api!", { status: 200 });

			if (controller) {
				controller.setServices(firebase, github, members, switchbot, privatePosts, accounts);
				controller.setRequest(request);
				controller.setAuthorization(authorization);
				controller.setEnv(env);
				controller.setUrl(url);
				controller.setCtx(ctx);
				return await controller.toResponse();
			}

			throw new HttpError(404, "NOT_FOUND", "Endpoint not found");

		} catch (e: any) {
			if (e instanceof HttpError) return e.toResponse();

			// スタックトレースは内部構造を晒すため、レスポンスには載せずログにのみ残す
			console.error("Unhandled error:", e?.name, e?.message, e?.stack);

			return HttpError.createInternalServerError().toResponse();
		}
	}
} satisfies ExportedHandler<Env>;
