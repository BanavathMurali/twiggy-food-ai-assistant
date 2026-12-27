import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Constraints } from "../contracts.js";
import { transaction } from "../database.js";
import { CommerceError } from "../errors.js";
import type { Profile } from "../policies.js";
import type { DishChoice, Message, Review, WebProfile } from "./contracts.js";

export type SavedProfile = Profile & { address: string };
export type ThreadContext = {
  review?: Review | null;
  last_order_id?: string;
  choices?: DishChoice[];
  choice_constraints?: Constraints;
};
type Thread = { messages: Message[]; context: ThreadContext };

const threadFields = "messages, context";
const profileFields = "id, city, diet, allergens, budget, address, delivery_point";

export class GenieStore {
  constructor(private readonly pool: Pool) {}

  async getProfile(accountId: string) {
    const { rows } = await this.pool.query<SavedProfile>(
      `SELECT ${profileFields} FROM user_profiles WHERE id = $1`, [accountId],
    );
    return rows[0];
  }

  saveProfile(accountId: string, profile: WebProfile) {
    return transaction(this.pool, async (client) => {
      const allergens = [...new Set(profile.allergens)];
      const values = [accountId, profile.city, profile.diet, allergens, profile.budget, profile.address, profile.delivery_point];
      await client.query(
        `INSERT INTO user_profiles (id, city, diet, allergens, budget, address, delivery_point)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
        values,
      );
      await client.query(
        "INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [accountId],
      );
      await client.query(
        "INSERT INTO genie_threads (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [accountId],
      );
      const { rows } = await client.query<{ busy: boolean }>(
        `SELECT COALESCE(turn_expires_at > now(), false) AS busy
         FROM genie_threads WHERE user_id = $1 FOR UPDATE`, [accountId],
      );
      if (rows[0].busy) throw new CommerceError("GENIE_BUSY", "Wait for Genie's current reply before editing your profile.", 409);
      await client.query("UPDATE carts SET version = version + 1 WHERE user_id = $1", [accountId]);
      const { rows: [saved] } = await client.query<SavedProfile>(
        `UPDATE user_profiles SET city = $2, diet = $3, allergens = $4, budget = $5, address = $6, delivery_point = $7
         WHERE id = $1 RETURNING ${profileFields}`,
        values,
      );
      await client.query(
        `UPDATE genie_threads SET context = context - 'review' - 'choices' - 'choice_constraints'
         WHERE user_id = $1`, [accountId],
      );
      return saved;
    });
  }

  async readThread(userId: string): Promise<Thread> {
    const { rows } = await this.pool.query<Thread>(
      `SELECT ${threadFields} FROM genie_threads WHERE user_id = $1`, [userId],
    );
    return rows[0] ?? { messages: [], context: {} };
  }

  async latestOrder(userId: string) {
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC, id DESC LIMIT 1", [userId],
    );
    return rows[0]?.id;
  }

  async beginTurn(userId: string) {
    const turnId = randomUUID();
    const { rows } = await this.pool.query<Thread>(
      `UPDATE genie_threads SET turn_id = $2, turn_expires_at = now() + interval '2 minutes'
       WHERE user_id = $1 AND (turn_expires_at IS NULL OR turn_expires_at <= now())
       RETURNING ${threadFields}`, [userId, turnId],
    );
    if (!rows[0]) throw new CommerceError("GENIE_BUSY", "Genie is still working on your previous message.", 409);
    return { ...rows[0], turnId };
  }

  async finishTurn(userId: string, turnId: string, messages: Message[], context: ThreadContext) {
    await this.pool.query(
      `UPDATE genie_threads SET messages = $3::jsonb, context = $4,
             turn_id = NULL, turn_expires_at = NULL
       WHERE user_id = $1 AND turn_id = $2`,
      [userId, turnId, JSON.stringify(messages), context],
    );
  }

  async releaseTurn(userId: string, turnId: string) {
    await this.pool.query(
      "UPDATE genie_threads SET turn_id = NULL, turn_expires_at = NULL WHERE user_id = $1 AND turn_id = $2",
      [userId, turnId],
    );
  }
}
