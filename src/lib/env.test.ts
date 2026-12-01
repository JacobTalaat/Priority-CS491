import { createECDH, generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readEnv } from "./env";

describe("readEnv", () => {
  it("throws naming DATABASE_URL when it is missing", () => {
    expect(() => readEnv({}).databaseUrl).toThrow(
      "Missing required environment variable DATABASE_URL"
    );
  });

  it("throws naming DATABASE_URL when it is empty", () => {
    expect(() => readEnv({ DATABASE_URL: "" }).databaseUrl).toThrow("DATABASE_URL");
  });

  it("throws naming CANVAS_TOKEN_ENCRYPTION_KEY when it is missing", () => {
    const source = { DATABASE_URL: "postgresql://localhost" };
    expect(() => readEnv(source).canvasTokenEncryptionKey).toThrow(
      "Missing required environment variable CANVAS_TOKEN_ENCRYPTION_KEY"
    );
  });

  it("throws when the key is valid base64 but not 32 bytes", () => {
    const source = {
      DATABASE_URL: "postgresql://localhost",
      CANVAS_TOKEN_ENCRYPTION_KEY: randomBytes(16).toString("base64"),
    };
    expect(() => readEnv(source).canvasTokenEncryptionKey).toThrow(
      "CANVAS_TOKEN_ENCRYPTION_KEY must be base64 encoding exactly 32 bytes"
    );
  });

  it("throws when the key is not base64 at all", () => {
    const source = {
      DATABASE_URL: "postgresql://localhost",
      CANVAS_TOKEN_ENCRYPTION_KEY: "not a base64 key!",
    };
    expect(() => readEnv(source).canvasTokenEncryptionKey).toThrow(
      "CANVAS_TOKEN_ENCRYPTION_KEY must be base64 encoding exactly 32 bytes"
    );
  });

  it("accepts a base64 key that decodes to exactly 32 bytes", () => {
    const source = {
      DATABASE_URL: "postgresql://localhost",
      CANVAS_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    };
    expect(readEnv(source).canvasTokenEncryptionKey).toBe(source.CANVAS_TOKEN_ENCRYPTION_KEY);
  });

  it("defaults CANVAS_BASE_URL when it is absent", () => {
    expect(readEnv({}).canvasBaseUrl).toBe("https://canvas.instructure.com");
  });

  it("strips a trailing slash from CANVAS_BASE_URL", () => {
    expect(readEnv({ CANVAS_BASE_URL: "https://canvas.example.edu/" }).canvasBaseUrl).toBe(
      "https://canvas.example.edu"
    );
  });
});

describe("readEnv APNS variables", () => {
  // .p8 files carry a PKCS#8 PEM, exactly what Apple's console hands out.
  const apnsPrivateKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const pem = apnsPrivateKey.export({ type: "pkcs8", format: "pem" }).toString().trim();
  const valid = {
    APNS_KEY_ID: "KEY1234567",
    APNS_TEAM_ID: "TEAM123456",
    APNS_PRIVATE_KEY: pem,
    APNS_BUNDLE_ID: "edu.priority.app",
  };

  it("returns null when none of the variables is set, empty strings included", () => {
    expect(readEnv({}).apns).toBeNull();
    expect(readEnv({
      APNS_KEY_ID: "",
      APNS_TEAM_ID: "",
      APNS_PRIVATE_KEY: "",
      APNS_BUNDLE_ID: "",
    }).apns).toBeNull();
  });

  it("throws naming every missing variable when only some are set", () => {
    const errorText = (() => {
      try {
        void readEnv({ APNS_KEY_ID: "KEY1234567" }).apns;
        return "";
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    })();
    expect(errorText).toContain("APNS_TEAM_ID");
    expect(errorText).toContain("APNS_PRIVATE_KEY");
    expect(errorText).toContain("APNS_BUNDLE_ID");
    expect(() =>
      readEnv({ ...valid, APNS_BUNDLE_ID: undefined }).apns,
    ).toThrow("Apple push is only partly configured");
  });

  it("parses a complete set and defaults the environment to sandbox", () => {
    expect(readEnv(valid).apns).toEqual({
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      privateKeyPem: pem,
      bundleId: "edu.priority.app",
      environment: "sandbox",
    });
  });

  it("honours APNS_ENVIRONMENT=production", () => {
    expect(readEnv({ ...valid, APNS_ENVIRONMENT: "production" }).apns?.environment).toBe(
      "production",
    );
  });

  it("defaults APNS_ENVIRONMENT to sandbox when .env.example's empty string ships", () => {
    expect(readEnv({ ...valid, APNS_ENVIRONMENT: "" }).apns?.environment).toBe("sandbox");
  });

  it("rejects an environment value that is neither sandbox nor production", () => {
    expect(() => readEnv({ ...valid, APNS_ENVIRONMENT: "staging" }).apns).toThrow(
      'APNS_ENVIRONMENT must be "sandbox" or "production"',
    );
  });

  it("rejects a key id or team id of the wrong length", () => {
    expect(() => readEnv({ ...valid, APNS_KEY_ID: "KEY123456" }).apns).toThrow(
      "APNS_KEY_ID must be exactly 10 characters",
    );
    expect(() => readEnv({ ...valid, APNS_TEAM_ID: "TEAM12345678" }).apns).toThrow(
      "APNS_TEAM_ID must be exactly 10 characters",
    );
  });

  it("rejects a private key that does not parse at all", () => {
    expect(() =>
      readEnv({ ...valid, APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY----- not a pem" }).apns,
    ).toThrow("APNS_PRIVATE_KEY must be a .p8 private key PEM");
  });

  it("rejects a private key on a curve other than P-256", () => {
    const p384Pem = generateKeyPairSync("ec", { namedCurve: "P-384" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    expect(() => readEnv({ ...valid, APNS_PRIVATE_KEY: p384Pem }).apns).toThrow(
      "APNS_PRIVATE_KEY must be a P-256 (EC) private key",
    );
  });

  it("accepts escaped \\n sequences as line breaks in the .p8 value", () => {
    const escaped = pem.replace(/\r?\n/g, "\\n");
    expect(readEnv({ ...valid, APNS_PRIVATE_KEY: escaped }).apns?.privateKeyPem).toBe(pem);
  });
});

describe("CRON_SECRET", () => {
  it("throws naming CRON_SECRET when it is missing", () => {
    expect(() => readEnv({}).cronSecret).toThrow(
      "Missing required environment variable CRON_SECRET"
    );
  });

  it("throws naming CRON_SECRET when it is empty", () => {
    expect(() => readEnv({ CRON_SECRET: "" }).cronSecret).toThrow("CRON_SECRET");
  });

  it("throws when CRON_SECRET is shorter than 32 characters", () => {
    expect(() => readEnv({ CRON_SECRET: "short-secret" }).cronSecret).toThrow(
      "CRON_SECRET must be at least 32 characters"
    );
  });

  it("accepts a secret of at least 32 characters", () => {
    const secret = "cron-secret-that-is-at-least-thirty-two-characters-long";
    expect(readEnv({ CRON_SECRET: secret }).cronSecret).toBe(secret);
  });
});

describe("SYNC_ALERT_WEBHOOK_URL", () => {
  it("returns null when it is unset", () => {
    expect(readEnv({}).syncAlertWebhookUrl).toBeNull();
  });

  it("returns null when it is blank", () => {
    expect(readEnv({ SYNC_ALERT_WEBHOOK_URL: "" }).syncAlertWebhookUrl).toBeNull();
    expect(readEnv({ SYNC_ALERT_WEBHOOK_URL: "   " }).syncAlertWebhookUrl).toBeNull();
  });

  it("throws naming SYNC_ALERT_WEBHOOK_URL when it is not a URL at all", () => {
    expect(() => readEnv({ SYNC_ALERT_WEBHOOK_URL: "not a url" }).syncAlertWebhookUrl).toThrow(
      "SYNC_ALERT_WEBHOOK_URL"
    );
  });

  it("rejects a plain http URL even on a Discord host", () => {
    expect(() =>
      readEnv({ SYNC_ALERT_WEBHOOK_URL: "http://discord.com/api/webhooks/1/secret" }).syncAlertWebhookUrl
    ).toThrow("SYNC_ALERT_WEBHOOK_URL must be an https Discord webhook URL");
  });

  it("rejects a host that is not Discord", () => {
    expect(() =>
      readEnv({ SYNC_ALERT_WEBHOOK_URL: "https://slack.example.com/api/webhooks/1/x" }).syncAlertWebhookUrl
    ).toThrow("SYNC_ALERT_WEBHOOK_URL must be an https Discord webhook URL");
  });

  it("rejects a Discord host whose path is not a webhook path", () => {
    expect(() =>
      readEnv({ SYNC_ALERT_WEBHOOK_URL: "https://discord.com/api/other" }).syncAlertWebhookUrl
    ).toThrow("SYNC_ALERT_WEBHOOK_URL must be an https Discord webhook URL");
  });

  it("accepts a Discord webhook URL on discord.com", () => {
    const url = "https://discord.com/api/webhooks/12345/really-a-secret";
    expect(readEnv({ SYNC_ALERT_WEBHOOK_URL: url }).syncAlertWebhookUrl).toBe(url);
  });

  it("accepts a Discord webhook URL on discordapp.com", () => {
    const url = "https://discordapp.com/api/webhooks/12345/really-a-secret";
    expect(readEnv({ SYNC_ALERT_WEBHOOK_URL: url }).syncAlertWebhookUrl).toBe(url);
  });

  it("accepts a webhook URL surrounded by whitespace", () => {
    expect(
      readEnv({ SYNC_ALERT_WEBHOOK_URL: " https://discord.com/api/webhooks/1/x " }).syncAlertWebhookUrl
    ).toBe("https://discord.com/api/webhooks/1/x");
  });
});

describe("AI_BASE_URL", () => {
  it("throws naming AI_BASE_URL when it is missing", () => {
    expect(() => readEnv({}).aiBaseUrl).toThrow("AI_BASE_URL");
  });

  it("throws naming AI_BASE_URL when it is not a URL at all", () => {
    expect(() => readEnv({ AI_BASE_URL: "not a url" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must be an https URL"
    );
  });

  it("rejects a remote http URL", () => {
    expect(() => readEnv({ AI_BASE_URL: "http://api.example.com" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must be an https URL"
    );
  });

  it("rejects a scheme that is neither http nor https", () => {
    expect(() => readEnv({ AI_BASE_URL: "ftp://127.0.0.1" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must be an https URL"
    );
  });

  it("rejects a URL with a query string", () => {
    expect(() => readEnv({ AI_BASE_URL: "https://api.example.com/v1?key=x" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must not include a query string or fragment"
    );
  });

  it("rejects a URL with a fragment", () => {
    expect(() => readEnv({ AI_BASE_URL: "https://api.example.com/v1#top" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must not include a query string or fragment"
    );
  });

  it("rejects a bare query marker that parsing would strip", () => {
    expect(() => readEnv({ AI_BASE_URL: "https://a.com/v1?" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must not include a query string or fragment"
    );
  });

  it("rejects a bare fragment marker that parsing would strip", () => {
    expect(() => readEnv({ AI_BASE_URL: "https://a.com/v1#" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must not include a query string or fragment"
    );
  });

  it("rejects a base URL with embedded credentials", () => {
    expect(() => readEnv({ AI_BASE_URL: "https://u:p@a.com/v1" }).aiBaseUrl).toThrow(
      "AI_BASE_URL must not include credentials"
    );
  });

  it("accepts a padded URL and returns the canonical form without padding or a trailing slash", () => {
    expect(readEnv({ AI_BASE_URL: " https://a.com/v1/ " }).aiBaseUrl).toBe("https://a.com/v1");
  });

  it("accepts an https URL with trailing slashes and strips them", () => {
    expect(readEnv({ AI_BASE_URL: "https://api.example.com/v1/" }).aiBaseUrl).toBe(
      "https://api.example.com/v1"
    );
  });

  it("accepts a local http URL and returns it without a trailing slash", () => {
    expect(readEnv({ AI_BASE_URL: "http://127.0.0.1:8787/v1/" }).aiBaseUrl).toBe(
      "http://127.0.0.1:8787/v1"
    );
    expect(readEnv({ AI_BASE_URL: "http://localhost:8787/v1" }).aiBaseUrl).toBe(
      "http://localhost:8787/v1"
    );
    expect(readEnv({ AI_BASE_URL: "http://[::1]:8787/v1" }).aiBaseUrl).toBe("http://[::1]:8787/v1");
  });
});

describe("AI_MODEL", () => {
  it("throws naming AI_MODEL when it is missing", () => {
    expect(() => readEnv({}).aiModel).toThrow("Missing required environment variable AI_MODEL");
  });

  it("throws naming AI_MODEL when it is blank", () => {
    expect(() => readEnv({ AI_MODEL: "   " }).aiModel).toThrow("AI_MODEL");
  });

  it("returns a trimmed model name", () => {
    expect(readEnv({ AI_MODEL: " model-x " }).aiModel).toBe("model-x");
  });
});

describe("AI_API_KEY", () => {
  it("throws naming only the variable when it is missing", () => {
    expect(() => readEnv({}).aiApiKey).toThrow(
      "Missing required environment variable AI_API_KEY"
    );
  });

  it("throws naming only the variable when it is blank", () => {
    const errorText = (() => {
      try {
        void readEnv({ AI_API_KEY: "   " }).aiApiKey;
        return "";
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    })();
    expect(errorText).toContain("AI_API_KEY");
    expect(() => readEnv({ AI_API_KEY: "" }).aiApiKey).toThrow(
      "Missing required environment variable AI_API_KEY"
    );
  });
});

describe("AI_REASONING", () => {
  it("defaults when it is unset or blank", () => {
    expect(readEnv({}).aiReasoning).toBe("default");
    expect(readEnv({ AI_REASONING: undefined }).aiReasoning).toBe("default");
    expect(readEnv({ AI_REASONING: "" }).aiReasoning).toBe("default");
    expect(readEnv({ AI_REASONING: "   " }).aiReasoning).toBe("default");
  });

  it("accepts off case-insensitively with surrounding spaces", () => {
    expect(readEnv({ AI_REASONING: "off" }).aiReasoning).toBe("off");
    expect(readEnv({ AI_REASONING: " OFF " }).aiReasoning).toBe("off");
  });

  it("rejects any other value", () => {
    expect(() => readEnv({ AI_REASONING: "on" }).aiReasoning).toThrow(
      "AI_REASONING must be off or left empty"
    );
    expect(() => readEnv({ AI_REASONING: "enabled" }).aiReasoning).toThrow(
      "AI_REASONING must be off or left empty"
    );
  });
});

describe("Supabase variables", () => {
  it("throws naming NEXT_PUBLIC_SUPABASE_URL when it is missing", () => {
    expect(() => readEnv({}).supabaseUrl).toThrow(
      "Missing required environment variable NEXT_PUBLIC_SUPABASE_URL"
    );
  });

  it("throws naming NEXT_PUBLIC_SUPABASE_URL when it is not a URL", () => {
    expect(() => readEnv({ NEXT_PUBLIC_SUPABASE_URL: "not a url" }).supabaseUrl).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL must be an https URL"
    );
  });

  it("rejects a remote http Supabase URL", () => {
    expect(() => readEnv({ NEXT_PUBLIC_SUPABASE_URL: "http://abc123.supabase.co" }).supabaseUrl).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL must be an https URL"
    );
  });

  it("accepts a local http Supabase URL for Supabase CLI development", () => {
    expect(readEnv({ NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321" }).supabaseUrl).toBe(
      "http://localhost:54321"
    );
  });

  it("rejects a Supabase URL with a query string, fragment, or credentials", () => {
    expect(() =>
      readEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://abc123.supabase.co/?key=x" }).supabaseUrl
    ).toThrow("NEXT_PUBLIC_SUPABASE_URL must not include a query string or fragment");
    expect(() => readEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://abc123.supabase.co/#y" }).supabaseUrl).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL must not include a query string or fragment"
    );
    expect(() => readEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://u:p@abc123.supabase.co" }).supabaseUrl).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL must not include credentials"
    );
  });

  it("strips a trailing slash from the Supabase URL", () => {
    expect(readEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://abc123.supabase.co/" }).supabaseUrl).toBe(
      "https://abc123.supabase.co"
    );
  });

  it("throws naming the publishable key when it is missing or blank", () => {
    expect(() => readEnv({}).supabasePublishableKey).toThrow(
      "Missing required environment variable NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
    );
    expect(() => readEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "   " }).supabasePublishableKey).toThrow(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
    );
  });

  it("returns a trimmed publishable key", () => {
    expect(readEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: " sb_publishable_x " }).supabasePublishableKey).toBe(
      "sb_publishable_x"
    );
  });

  it("throws naming SUPABASE_SECRET_KEY when it is missing or blank", () => {
    expect(() => readEnv({}).supabaseSecretKey).toThrow(
      "Missing required environment variable SUPABASE_SECRET_KEY"
    );
    expect(() => readEnv({ SUPABASE_SECRET_KEY: "    " }).supabaseSecretKey).toThrow("SUPABASE_SECRET_KEY");
  });
});

describe("AI price and budget variables", () => {
  function setup(): Record<string, string | undefined> {
    return {
      AI_INPUT_USD_PER_MILLION_TOKENS: "0.15",
      AI_OUTPUT_USD_PER_MILLION_TOKENS: "0.6",
      AI_MONTHLY_BUDGET_USD: "2.99",
    };
  }

  it("throws naming each price variable when it is missing", () => {
    const missingInput = { ...setup(), AI_INPUT_USD_PER_MILLION_TOKENS: undefined };
    expect(() => readEnv(missingInput).aiInputMicrosPerMillion).toThrow(
      "Missing required environment variable AI_INPUT_USD_PER_MILLION_TOKENS"
    );
    const missingOutput = { ...setup(), AI_OUTPUT_USD_PER_MILLION_TOKENS: undefined };
    expect(() => readEnv(missingOutput).aiOutputMicrosPerMillion).toThrow(
      "Missing required environment variable AI_OUTPUT_USD_PER_MILLION_TOKENS"
    );
  });

  it("converts decimal dollar strings to integer micro-dollars without floats", () => {
    expect(
      readEnv({
        AI_INPUT_USD_PER_MILLION_TOKENS: "0.15",
        AI_OUTPUT_USD_PER_MILLION_TOKENS: "0",
        AI_MONTHLY_BUDGET_USD: "2.99",
      }).aiInputMicrosPerMillion
    ).toBe(150000);
    expect(
      readEnv({
        AI_INPUT_USD_PER_MILLION_TOKENS: "0",
        AI_OUTPUT_USD_PER_MILLION_TOKENS: "0",
        AI_MONTHLY_BUDGET_USD: "2.99",
      }).aiOutputMicrosPerMillion
    ).toBe(0);
    expect(readEnv(setup()).aiInputMicrosPerMillion).toBe(150000);
    expect(readEnv(setup()).aiOutputMicrosPerMillion).toBe(600000);
    expect(readEnv({ ...setup(), AI_INPUT_USD_PER_MILLION_TOKENS: "1" }).aiInputMicrosPerMillion).toBe(
      1000000
    );
  });

  it("allows a price of 0 for free models", () => {
    const zeroPrices = {
      AI_INPUT_USD_PER_MILLION_TOKENS: "0",
      AI_OUTPUT_USD_PER_MILLION_TOKENS: "0",
      AI_MONTHLY_BUDGET_USD: "2.99",
    };
    expect(readEnv(zeroPrices).aiInputMicrosPerMillion).toBe(0);
    expect(readEnv(zeroPrices).aiOutputMicrosPerMillion).toBe(0);
  });

  it("rejects malformed price strings", () => {
    for (const bad of ["-1", "1e3", "0.1234567", "abc"]) {
      expect(() => readEnv({ ...setup(), AI_INPUT_USD_PER_MILLION_TOKENS: bad }).aiInputMicrosPerMillion).toThrow(
        "AI_INPUT_USD_PER_MILLION_TOKENS"
      );
      expect(() => readEnv({ ...setup(), AI_OUTPUT_USD_PER_MILLION_TOKENS: bad }).aiOutputMicrosPerMillion).toThrow(
        "AI_OUTPUT_USD_PER_MILLION_TOKENS"
      );
    }
  });

  it("rejects a price above 1000 USD", () => {
    expect(() => readEnv({ ...setup(), AI_INPUT_USD_PER_MILLION_TOKENS: "1000.000001" }).aiInputMicrosPerMillion).toThrow(
      "AI_INPUT_USD_PER_MILLION_TOKENS must be at most 1000 USD per million tokens"
    );
  });

  it("throws naming AI_MONTHLY_BUDGET_USD when it is missing and rejects a budget of 0", () => {
    expect(() => readEnv({}).aiMonthlyBudgetMicros).toThrow(
      "Missing required environment variable AI_MONTHLY_BUDGET_USD"
    );
    expect(() => readEnv({ AI_MONTHLY_BUDGET_USD: "0" }).aiMonthlyBudgetMicros).toThrow(
      "AI_MONTHLY_BUDGET_USD must be greater than 0"
    );
  });

  it("rejects a malformed budget", () => {
    for (const bad of ["-1", "1e3", "0.1234567", "abc"]) {
      expect(() => readEnv({ AI_MONTHLY_BUDGET_USD: bad }).aiMonthlyBudgetMicros).toThrow(
        "AI_MONTHLY_BUDGET_USD"
      );
    }
  });

  it("converts the budget to integer micro-dollars", () => {
    expect(readEnv({ AI_MONTHLY_BUDGET_USD: "0.15" }).aiMonthlyBudgetMicros).toBe(150000);
  });

  it("defaults AI_TIMEOUT_MS to 60000 when it is absent", () => {
    expect(readEnv({}).aiTimeoutMs).toBe(60000);
    expect(readEnv({ AI_TIMEOUT_MS: "" }).aiTimeoutMs).toBe(60000);
  });

  it("accepts AI_TIMEOUT_MS inside the 1000..300000 range", () => {
    expect(readEnv({ AI_TIMEOUT_MS: "15000" }).aiTimeoutMs).toBe(15000);
    expect(readEnv({ AI_TIMEOUT_MS: "300000" }).aiTimeoutMs).toBe(300000);
  });

  it("rejects AI_TIMEOUT_MS outside the range or not an integer", () => {
    expect(() => readEnv({ AI_TIMEOUT_MS: "999" }).aiTimeoutMs).toThrow("AI_TIMEOUT_MS");
    expect(() => readEnv({ AI_TIMEOUT_MS: "300001" }).aiTimeoutMs).toThrow("AI_TIMEOUT_MS");
    expect(() => readEnv({ AI_TIMEOUT_MS: "1500.5" }).aiTimeoutMs).toThrow("AI_TIMEOUT_MS");
    expect(() => readEnv({ AI_TIMEOUT_MS: "1e4" }).aiTimeoutMs).toThrow("AI_TIMEOUT_MS");
    expect(() => readEnv({ AI_TIMEOUT_MS: "abc" }).aiTimeoutMs).toThrow("AI_TIMEOUT_MS");
  });
});

describe("readEnv VAPID keys", () => {
  // Real P-256 pair: only a matching pair reaches the forms web-push signs with.
  const pair = (() => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return { publicKey: ecdh.getPublicKey("base64url"), privateKey: ecdh.getPrivateKey("base64url") };
  })();
  const otherPair = (() => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return { publicKey: ecdh.getPublicKey("base64url"), privateKey: ecdh.getPrivateKey("base64url") };
  })();
  const publicKey = pair.publicKey;
  const privateKey = pair.privateKey;
  const base = { DATABASE_URL: "postgresql://localhost" };

  it("accepts the keys web-push generates and a mailto: subject", () => {
    const parsed = readEnv({
      ...base,
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: "mailto:push@example.com",
    });
    expect(parsed.vapidPublicKey).toBe(publicKey);
    expect(parsed.vapidPrivateKey).toBe(privateKey);
    expect(parsed.vapidSubject).toBe("mailto:push@example.com");
  });

  it("accepts an https: subject", () => {
    const parsed = readEnv({
      ...base,
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: "https://priority.example.edu/contact",
    });
    expect(parsed.vapidSubject).toBe("https://priority.example.edu/contact");
  });

  it("rejects a non-empty VAPID_SUBJECT that is not a mailto: or https: URL", () => {
    for (const subject of ["push@example.com", "ftp://push.example.com"]) {
      expect(() =>
        readEnv({
          ...base,
          VAPID_PUBLIC_KEY: publicKey,
          VAPID_PRIVATE_KEY: privateKey,
          VAPID_SUBJECT: subject,
        }).vapidSubject,
      ).toThrow("VAPID_SUBJECT must be a mailto: or https: URL");
    }
  });

  it("rejects the public key of one pair paired with another pair's private key", () => {
    let message = "no throw";
    try {
      void readEnv({
        ...base,
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: otherPair.privateKey,
        VAPID_SUBJECT: "mailto:push@example.com",
      }).vapidPrivateKey;
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(
      "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not form a key pair. Generate them together with npx web-push generate-vapid-keys.",
    );
  });

  it("accepts a mailto: subject without an address because the scheme is what the push service reads", () => {
    const parsed = readEnv({
      ...base,
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: "mailto:",
    });
    expect(parsed.vapidSubject).toBe("mailto:");
  });

  it("rejects a key that is not base64url", () => {
    let message = "no throw";
    try {
      const parsed = readEnv({ ...base, VAPID_PUBLIC_KEY: "not a key!", VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "mailto:" });
      message = "returned " + parsed.vapidPublicKey;
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("VAPID_PUBLIC_KEY must be base64url encoding exactly 65 bytes");
  });

  it("rejects a key of the wrong length", () => {
    let message = "no throw";
    try {
      const parsed = readEnv({ ...base, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey.slice(1), VAPID_SUBJECT: "mailto:" });
      message = "returned " + parsed.vapidPrivateKey;
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("VAPID_PRIVATE_KEY must be base64url encoding exactly 32 bytes");
  });

  it("names the missing key", () => {
    expect(() => readEnv({ ...base }).vapidPublicKey).toThrow(
      "Missing required environment variable VAPID_PUBLIC_KEY",
    );
    // Reading the private key validates the pair, so its error names the
    // missing PUBLIC half first.
    expect(() => readEnv({ DATABASE_URL: "postgresql://localhost" }).vapidPrivateKey).toThrow(
      "Missing required environment variable VAPID_PUBLIC_KEY",
    );
    expect(() =>
      readEnv({ ...base, VAPID_PUBLIC_KEY: publicKey }).vapidPrivateKey,
    ).toThrow("Missing required environment variable VAPID_PRIVATE_KEY");
    expect(() => readEnv({ ...base }).vapidSubject).toThrow(
      "Missing required environment variable VAPID_SUBJECT",
    );
  });
});
