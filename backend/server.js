
const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET;

// ======================================
// CORS AND MIDDLEWARE
// ======================================

const allowedOrigins = [
    process.env.FRONTEND_URL,
    ...(process.env.CORS_ORIGIN || "")
        .split(",")
        .map(origin => origin.trim()),
    "http://localhost:5500",
    "http://127.0.0.1:5500"
].filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }

        return callback(
            new Error("Origin is not allowed by SkyTrack CORS policy.")
        );
    }
}));

app.use(express.json({ limit: "1mb" }));

// ======================================
// 1. DATABASE SETUP - NEON POSTGRESQL
// ======================================

if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing. Add your Neon connection string.");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

async function initializeDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS flight_positions (
            id BIGSERIAL PRIMARY KEY,
            icao24 TEXT NOT NULL,
            callsign TEXT,
            country TEXT,
            latitude DOUBLE PRECISION NOT NULL,
            longitude DOUBLE PRECISION NOT NULL,
            altitude_m DOUBLE PRECISION,
            speed_ms DOUBLE PRECISION,
            direction DOUBLE PRECISION,
            on_ground BOOLEAN,
            recorded_at BIGINT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_aircraft_time
        ON flight_positions (icao24, recorded_at);

        CREATE TABLE IF NOT EXISTS users (
            id BIGSERIAL PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password TEXT NOT NULL,
            created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS password_reset_tokens (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL
                REFERENCES users(id) ON DELETE CASCADE,
            token_hash TEXT NOT NULL UNIQUE,
            expires_at BIGINT NOT NULL,
            used_at BIGINT,
            created_at BIGINT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_password_reset_user
        ON password_reset_tokens (user_id);
    `);

    console.log("Neon PostgreSQL database connected and tables are ready!");
}

// ======================================
// 2. SAVE FLIGHT POSITIONS
// ======================================

let positionSaveCount = 0;

async function savePositions(aircraft) {
    if (!aircraft.length) return;

    const recordedAt = Date.now();
    const batchSize = 500;

    for (let start = 0; start < aircraft.length; start += batchSize) {
        const batch = aircraft.slice(start, start + batchSize);
        const values = [];

        const rows = batch.map((plane, index) => {
            const base = index * 10;

            values.push(
                plane.icao24,
                plane.callsign,
                plane.country,
                plane.latitude,
                plane.longitude,
                plane.altitudeMeters,
                plane.speedMs,
                plane.direction,
                Boolean(plane.onGround),
                recordedAt
            );

            return `(
                $${base + 1}, $${base + 2}, $${base + 3},
                $${base + 4}, $${base + 5}, $${base + 6},
                $${base + 7}, $${base + 8}, $${base + 9},
                $${base + 10}
            )`;
        });

        await pool.query(`
            INSERT INTO flight_positions (
                icao24, callsign, country, latitude, longitude,
                altitude_m, speed_ms, direction, on_ground, recorded_at
            )
            VALUES ${rows.join(", ")}
        `, values);
    }

    positionSaveCount++;

    if (positionSaveCount >= 100) {
        positionSaveCount = 0;

        await pool.query(
            `DELETE FROM flight_positions WHERE recorded_at < $1`,
            [Date.now() - (7 * 24 * 60 * 60 * 1000)]
        );
    }
}

// ======================================
// 3. AUTHENTICATION HELPERS
// ======================================

function createToken(user) {
    if (!JWT_SECRET) {
        throw new Error("JWT_SECRET is missing in .env file.");
    }

    return jwt.sign(
        { id: user.id, email: user.email },
        JWT_SECRET,
        { expiresIn: "7d" }
    );
}

function verifyToken(req, res, next) {
    try {
        if (!JWT_SECRET) {
            return res.status(500).json({
                success: false,
                message: "Authentication configuration is missing."
            });
        }

        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Please login to continue."
            });
        }

        const token = authHeader.split(" ")[1];
        req.user = jwt.verify(token, JWT_SECRET);

        next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired login session. Please login again."
        });
    }
}

// ======================================
// 4. USER SIGN UP API
// ======================================

app.post("/api/auth/signup", async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (
            typeof name !== "string" ||
            typeof email !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Please provide valid registration details."
            });
        }

        const cleanName = name.trim();
        const cleanEmail = email.trim().toLowerCase();

        if (cleanName.length < 2 || cleanName.length > 80) {
            return res.status(400).json({
                success: false,
                message: "Name must contain 2 to 80 characters."
            });
        }

        const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailPattern.test(cleanEmail) || cleanEmail.length > 254) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid email address."
            });
        }

        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({
                success: false,
                message: "Password must contain 8 to 128 characters."
            });
        }

        const existing = await pool.query(
            "SELECT id FROM users WHERE email = $1",
            [cleanEmail]
        );

        if (existing.rows.length) {
            return res.status(409).json({
                success: false,
                message: "An account with this email already exists."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);

        const result = await pool.query(`
            INSERT INTO users (name, email, password)
            VALUES ($1, $2, $3)
            RETURNING id
        `, [cleanName, cleanEmail, hashedPassword]);

        const user = {
            id: Number(result.rows[0].id),
            name: cleanName,
            email: cleanEmail
        };

        const token = createToken(user);

        res.status(201).json({
            success: true,
            message: "Account created successfully!",
            token,
            user
        });

    } catch (error) {
        console.error("Signup error:", error.message);

        if (error.code === "23505") {
            return res.status(409).json({
                success: false,
                message: "This email is already registered."
            });
        }

        res.status(500).json({
            success: false,
            message: "Unable to create account right now."
        });
    }
});

// ======================================
// 5. USER LOGIN API
// ======================================

app.post("/api/auth/login", async (req, res) => {
    try {
        const { email, password } = req.body;

        if (
            typeof email !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required."
            });
        }

        const cleanEmail = email.trim().toLowerCase();

        const result = await pool.query(`
            SELECT id, name, email, password
            FROM users
            WHERE email = $1
        `, [cleanEmail]);

        const user = result.rows[0];

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        const passwordMatches = await bcrypt.compare(
            password,
            user.password
        );

        if (!passwordMatches) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        const safeUser = {
            id: user.id,
            name: user.name,
            email: user.email
        };

        const token = createToken(safeUser);

        res.json({
            success: true,
            message: "Login successful!",
            token,
            user: safeUser
        });

    } catch (error) {
        console.error("Login error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to login right now."
        });
    }
});

// ======================================
// 6. VERIFY LOGIN / CURRENT USER API
// ======================================

app.get("/api/auth/me", verifyToken, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, name, email, created_at
            FROM users
            WHERE id = $1
        `, [req.user.id]);

        const user = result.rows[0];

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "User account not found."
            });
        }

        res.json({ success: true, user });

    } catch (error) {
        console.error("User verification error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to verify user."
        });
    }
});

// ======================================
// 7. FORGOT PASSWORD API
// ======================================

app.post("/api/auth/forgot-password", async (req, res) => {
    const genericMessage =
        "If an account exists with this email, a password reset link will be sent.";

    try {
        const { email } = req.body;

        if (typeof email !== "string" || email.length > 254) {
            return res.json({
                success: true,
                message: genericMessage
            });
        }

        const cleanEmail = email.trim().toLowerCase();

        const userResult = await pool.query(`
            SELECT id, name, email
            FROM users
            WHERE email = $1
        `, [cleanEmail]);

        const user = userResult.rows[0];

        if (!user) {
            return res.json({
                success: true,
                message: genericMessage
            });
        }

        const apiKey = process.env.RESEND_API_KEY;
        const emailFrom = process.env.EMAIL_FROM;
        const frontendUrl = process.env.FRONTEND_URL;

        if (!apiKey || !emailFrom || !frontendUrl) {
            console.error("Password recovery email configuration is missing.");

            return res.status(500).json({
                success: false,
                message: "Password recovery is temporarily unavailable."
            });
        }

        await pool.query(`
            DELETE FROM password_reset_tokens
            WHERE user_id = $1 AND used_at IS NULL
        `, [user.id]);

        const resetToken = crypto.randomBytes(32).toString("hex");

        const tokenHash = crypto
            .createHash("sha256")
            .update(resetToken)
            .digest("hex");

        const expiresAt = Date.now() + (30 * 60 * 1000);

        await pool.query(`
            INSERT INTO password_reset_tokens
            (user_id, token_hash, expires_at, created_at)
            VALUES ($1, $2, $3, $4)
        `, [user.id, tokenHash, expiresAt, Date.now()]);

        const resetUrl =
            `${frontendUrl.replace(/\/$/, "")}/reset-password.html?token=${resetToken}`;

        const safeName = user.name.replace(/[&<>"']/g, "");

        const response = await fetch(
            "https://api.resend.com/emails",
            {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    from: emailFrom,
                    to: [user.email],
                    subject: "SkyTrack - Reset Your Password",
                    html: `
                        <div style="
                            font-family:Arial,sans-serif;
                            max-width:550px;
                            margin:auto;
                            padding:30px;
                            background:#f8fafc;
                            color:#172033;
                            border-radius:12px;
                        ">
                            <h2 style="color:#0891b2;">
                                SkyTrack Password Recovery
                            </h2>
                            <p>Hello ${safeName},</p>
                            <p>
                                We received a request to reset your
                                SkyTrack account password.
                            </p>
                            <p>
                                Click the button below to create a new password.
                            </p>
                            <a href="${resetUrl}" style="
                                display:inline-block;
                                padding:13px 22px;
                                background:#0891b2;
                                color:white;
                                text-decoration:none;
                                border-radius:7px;
                                font-weight:bold;
                            ">Reset Password</a>
                            <p style="margin-top:25px;">
                                This link expires in 30 minutes and can
                                only be used once.
                            </p>
                            <p>
                                If you did not request this change,
                                you can ignore this email.
                            </p>
                            <p>Regards,<br>SkyTrack Team</p>
                        </div>
                    `
                }),
                signal: AbortSignal.timeout(15000)
            }
        );

        const result = await response.json();

        if (!response.ok) {
            console.error("Resend recovery email error:", result);

            await pool.query(`
                DELETE FROM password_reset_tokens
                WHERE token_hash = $1
            `, [tokenHash]);

            return res.status(502).json({
                success: false,
                message: "Unable to send the password recovery email."
            });
        }

        console.log("Password recovery email sent.");

        res.json({
            success: true,
            message: genericMessage
        });

    } catch (error) {
        console.error("Forgot password error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to process your request right now."
        });
    }
});

// ======================================
// 8. RESET PASSWORD API
// ======================================

app.post("/api/auth/reset-password", async (req, res) => {
    try {
        const { token, password } = req.body;

        if (
            typeof token !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid password reset request."
            });
        }

        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({
                success: false,
                message: "Password must contain 8 to 128 characters."
            });
        }

        const tokenHash = crypto
            .createHash("sha256")
            .update(token)
            .digest("hex");

        const resetResult = await pool.query(`
            SELECT id, user_id
            FROM password_reset_tokens
            WHERE token_hash = $1
            AND used_at IS NULL
            AND expires_at > $2
        `, [tokenHash, Date.now()]);

        const resetRecord = resetResult.rows[0];

        if (!resetRecord) {
            return res.status(400).json({
                success: false,
                message: "This reset link is invalid or expired. Please request a new one."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);
        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            const consumeResult = await client.query(`
                UPDATE password_reset_tokens
                SET used_at = $1
                WHERE id = $2
                AND used_at IS NULL
                AND expires_at > $3
                RETURNING id
            `, [Date.now(), resetRecord.id, Date.now()]);

            if (consumeResult.rowCount !== 1) {
                throw new Error("Reset link is invalid or already used.");
            }

            await client.query(`
                UPDATE users
                SET password = $1
                WHERE id = $2
            `, [hashedPassword, resetRecord.user_id]);

            await client.query(`
                DELETE FROM password_reset_tokens
                WHERE user_id = $1 AND id != $2
            `, [resetRecord.user_id, resetRecord.id]);

            await client.query("COMMIT");

        } catch (transactionError) {
            await client.query("ROLLBACK");
            throw transactionError;

        } finally {
            client.release();
        }

        res.json({
            success: true,
            message: "Password reset successful! Please login with your new password."
        });

    } catch (error) {
        console.error("Reset password error:", error.message);

        res.status(400).json({
            success: false,
            message: "Unable to reset password. Please request a new link."
        });
    }
});

// ======================================
// 9. RESEND TEST EMAIL API
// ======================================

app.post("/api/test-email", async (req, res) => {
    try {
        if (process.env.NODE_ENV === "production") {
            return res.status(404).json({
                success: false,
                message: "Not found."
            });
        }

        const apiKey = process.env.RESEND_API_KEY;
        const emailFrom = process.env.EMAIL_FROM;
        const recipient = process.env.TEST_EMAIL_TO;

        if (!apiKey || !emailFrom || !recipient) {
            return res.status(500).json({
                success: false,
                message: "Resend email configuration is missing in .env."
            });
        }

        const response = await fetch(
            "https://api.resend.com/emails",
            {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    from: emailFrom,
                    to: [recipient],
                    subject: "SkyTrack - Email Test Successful!",
                    html: `
                        <div style="font-family:Arial,sans-serif;padding:25px;">
                            <h2 style="color:#0891b2;">Welcome to SkyTrack!</h2>
                            <p>Your email connection is working successfully.</p>
                            <p>SkyTrack Password Recovery email testing is ready.</p>
                            <p>Regards,<br>SkyTrack Team</p>
                        </div>
                    `
                })
            }
        );

        const result = await response.json();

        if (!response.ok) {
            console.error("Resend error:", result);

            return res.status(502).json({
                success: false,
                message: "Resend could not send the test email."
            });
        }

        console.log("Test email sent successfully!");

        res.json({
            success: true,
            message: "SkyTrack test email sent successfully!"
        });

    } catch (error) {
        console.error("Test email error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to send test email."
        });
    }
});

// ======================================
// 10. OPENSKY API CONFIGURATION
// ======================================

const TOKEN_URL =
    "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";

const OPENSKY_URL =
    "https://opensky-network.org/api/states/all";

let accessToken = null;
let tokenExpiry = 0;

async function getAccessToken() {
    if (accessToken && Date.now() < tokenExpiry) {
        return accessToken;
    }

    const clientId = process.env.OPEN_SKY_CLIENT_ID;
    const clientSecret = process.env.OPEN_SKY_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
        throw new Error("OpenSky credentials are missing.");
    }

    const body = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret
    });

    try {
        console.log("Connecting to OpenSky authentication server...");

        const response = await fetch(TOKEN_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body,
            signal: AbortSignal.timeout(20000)
        });

        if (!response.ok) {
            const errorText = await response.text();

            console.error("OpenSky authentication HTTP status:",
                response.status
            );

            console.error("OpenSky response:", errorText);

            throw new Error(
                `OpenSky authentication failed with status ${response.status}`
            );
        }

        const data = await response.json();

        if (!data.access_token) {
            throw new Error("OpenSky did not return an access token.");
        }

        accessToken = data.access_token;

        tokenExpiry = Date.now() +
            ((data.expires_in || 1800) - 60) * 1000;

        console.log("OpenSky authentication successful!");

        return accessToken;

    } catch (error) {
        console.error("OpenSky authentication diagnostic:", {
            name: error.name,
            message: error.message,
            cause: error.cause?.message || "No additional cause"
        });

        throw error;
    }
}

// ======================================
// 11. HOME ROUTE
// ======================================

app.get("/", (req, res) => {
    res.send("SkyTrack Aviation Intelligence Backend is Running!");
});

// ======================================
// 12. API STATUS
// ======================================

app.get("/api/status", (req, res) => {
    res.json({
        success: true,
        message: "SkyTrack API is working!",
        backend: "Node.js + Express",
        database: "Neon PostgreSQL connected",
        authentication: "Enabled"
    });
});

// ======================================
// ======================================
// TEMPORARY FLIGHT SOURCE CONNECTIVITY TEST
// ======================================

app.get("/api/diagnostics/flight-sources", async (req, res) => {
    const results = {};

    // Test 1: OpenSky
    try {
        const token = await getAccessToken();

        const response = await fetch(
            OPENSKY_URL + "?lamin=6&lomin=68&lamax=37&lomax=98",
            {
                headers: {
                    Authorization: `Bearer ${token}`
                },
                signal: AbortSignal.timeout(15000)
            }
        );

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();

        results.openSky = {
            connected: true,
            totalAircraft: (data.states || []).filter(
                plane => plane[5] !== null && plane[6] !== null
            ).length
        };

    } catch (error) {
        results.openSky = {
            connected: false,
            error: error.message
        };
    }

    // Test 2: adsb.lol
    try {
        const response = await fetch(
            "https://api.adsb.lol/v2/point/22.5/78.9/250",
            {
                headers: {
                    Accept: "application/json"
                },
                signal: AbortSignal.timeout(15000)
            }
        );

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();

        results.adsbLol = {
            connected: true,
            totalAircraft: Array.isArray(data.ac)
                ? data.ac.filter(
                    plane => plane.lat != null && plane.lon != null
                ).length
                : 0,
            lastUpdated: data.now
                ? new Date(data.now).toISOString()
                : null
        };

    } catch (error) {
        results.adsbLol = {
            connected: false,
            error: error.message
        };
    }

    // Test 3: General internet connectivity
    const testUrls = {
        google: "https://www.google.com",
        cloudflare: "https://1.1.1.1",
        adsb: "https://api.adsb.lol"
    };

    results.network = {};

    for (const [name, url] of Object.entries(testUrls)) {
        try {
            const response = await fetch(url, {
                signal: AbortSignal.timeout(10000)
            });

            results.network[name] = {
                connected: true,
                status: response.status
            };

        } catch (error) {
            results.network[name] = {
                connected: false,
                error: error.message,
                cause: error.cause?.code || null
            };
        }
    }

    res.json({
        success: true,
        message: "Flight source connectivity test completed.",
        results
    });
});

// ======================================
// ======================================
// 13. LIVE AIRCRAFT DATA
// ======================================

app.get("/api/flights", async (req, res) => {
    try {
        const token = await getAccessToken();

        const flightResponse = await fetch(
            OPENSKY_URL + "?lamin=6&lomin=68&lamax=37&lomax=98",
            {
                headers: {
                    Authorization: `Bearer ${token}`
                },
                signal: AbortSignal.timeout(20000)
            }
        );

        if (!flightResponse.ok) {
            console.error(
                "Flight API error:",
                await flightResponse.text()
            );

            return res.status(flightResponse.status).json({
                success: false,
                message: "Unable to fetch aircraft data from OpenSky."
            });
        }

        const data = await flightResponse.json();
        const states = data.states || [];

        const aircraft = states
            .filter(plane =>
                plane[5] !== null &&
                plane[6] !== null
            )
            .map(plane => ({
                icao24: plane[0],
                callsign: plane[1]?.trim() || "Unknown",
                country: plane[2],
                longitude: plane[5],
                latitude: plane[6],
                altitudeMeters: plane[7],
                altitude: plane[7] !== null
                    ? Math.round(plane[7]) + " m"
                    : "Unknown",
                onGround: plane[8],
                speedMs: plane[9],
                speed: plane[9] !== null
                    ? Math.round(plane[9] * 3.6) + " km/h"
                    : "Unknown",
                direction: plane[10],
                verticalRate: plane[11]
            }));

        await savePositions(aircraft);

        res.json({
            success: true,
            source: "OpenSky Network",
            totalAircraft: aircraft.length,
            lastUpdated: new Date().toISOString(),
            aircraft
        });

    } catch (error) {
        console.error("Server error:", error.message);

        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// ======================================
// 14. AIRCRAFT ROUTE HISTORY
// ======================================

app.get("/api/flights/:icao24/history", async (req, res) => {
    try {
        const icao24 = req.params.icao24.toLowerCase();

        const requestedLimit = Number(req.query.limit) || 500;
        const limit = Math.min(Math.max(requestedLimit, 1), 1000);

        const result = await pool.query(`
            SELECT
                latitude,
                longitude,
                altitude_m AS altitude,
                speed_ms AS speed,
                direction,
                on_ground AS "onGround",
                recorded_at AS "recordedAt"
            FROM flight_positions
            WHERE icao24 = $1
            ORDER BY recorded_at ASC
            LIMIT $2
        `, [icao24, limit]);

        const positions = result.rows.map(position => ({
            ...position,
            recordedAt: Number(position.recordedAt)
        }));

        res.json({
            success: true,
            icao24,
            totalPositions: positions.length,
            positions
        });

    } catch (error) {
        console.error("History error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to retrieve flight history."
        });
    }
});

// ======================================
// 15. HISTORY DATABASE STATISTICS
// ======================================

app.get("/api/history/stats", async (req, res) => {
    try {
        const statsResult = await pool.query(`
            SELECT
                COUNT(*)::INTEGER AS "totalPositions",
                COUNT(DISTINCT icao24)::INTEGER AS "trackedAircraft"
            FROM flight_positions
        `);

        res.json({
            success: true,
            database: statsResult.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// ======================================
// 16. AVIATION WEATHER - METAR API
// ======================================

const METAR_API_URL =
    "https://aviationweather.gov/api/data/metar";

const allowedAirports = {
    VAAH: "Ahmedabad",
    VIDP: "Delhi",
    VABB: "Mumbai",
    VOBL: "Bengaluru"
};

const metarCache = new Map();

app.get("/api/weather/metar", async (req, res) => {
    try {
        const airport = String(req.query.airport || "")
            .toUpperCase()
            .trim();

        if (!allowedAirports[airport]) {
            return res.status(400).json({
                success: false,
                message: "Invalid airport code."
            });
        }

        const cached = metarCache.get(airport);

        if (cached && Date.now() - cached.timestamp < 60000) {
            return res.json(cached.data);
        }

        const url = new URL(METAR_API_URL);
        url.searchParams.set("ids", airport);
        url.searchParams.set("format", "json");

        const response = await fetch(url, {
            headers: {
                "User-Agent": "SkyTrack-Aviation-Intelligence/1.0"
            },
            signal: AbortSignal.timeout(15000)
        });

        if (response.status === 204) {
            return res.status(404).json({
                success: false,
                message: "No recent METAR report is available for this airport."
            });
        }

        if (!response.ok) {
            throw new Error(
                `Aviation weather service returned ${response.status}`
            );
        }

        const reports = await response.json();

        if (!Array.isArray(reports) || reports.length === 0) {
            return res.status(404).json({
                success: false,
                message: "No METAR report found for this airport."
            });
        }

        const result = {
            success: true,
            source: "AviationWeather.gov",
            airport: allowedAirports[airport],
            airportCode: airport,
            metar: reports[0]
        };

        metarCache.set(airport, {
            timestamp: Date.now(),
            data: result
        });

        res.json(result);

    } catch (error) {
        console.error("METAR API error:", error.message);

        res.status(502).json({
            success: false,
            message: "Unable to retrieve METAR data right now."
        });
    }
});

// ======================================
// 17. AVIATION WEATHER - TAF API
// ======================================

const TAF_API_URL =
    "https://aviationweather.gov/api/data/taf";

const tafCache = new Map();

app.get("/api/weather/taf", async (req, res) => {
    try {
        const airport = String(req.query.airport || "")
            .toUpperCase()
            .trim();

        if (!allowedAirports[airport]) {
            return res.status(400).json({
                success: false,
                message: "Invalid airport code."
            });
        }

        const cached = tafCache.get(airport);

        if (cached && Date.now() - cached.timestamp < 60000) {
            return res.json(cached.data);
        }

        const url = new URL(TAF_API_URL);
        url.searchParams.set("ids", airport);
        url.searchParams.set("format", "json");

        const response = await fetch(url, {
            headers: {
                "User-Agent": "SkyTrack-Aviation-Intelligence/1.0"
            },
            signal: AbortSignal.timeout(15000)
        });

        if (response.status === 204) {
            return res.status(404).json({
                success: false,
                message: "No TAF forecast available for this airport."
            });
        }

        if (!response.ok) {
            throw new Error(
                `Aviation weather service returned ${response.status}`
            );
        }

        const reports = await response.json();

        if (!Array.isArray(reports) || reports.length === 0) {
            return res.status(404).json({
                success: false,
                message: "No TAF forecast found for this airport."
            });
        }

        const result = {
            success: true,
            source: "AviationWeather.gov",
            airport: allowedAirports[airport],
            airportCode: airport,
            taf: reports[0]
        };

        tafCache.set(airport, {
            timestamp: Date.now(),
            data: result
        });

        res.json(result);

    } catch (error) {
        console.error("TAF API error:", error.message);

        res.status(502).json({
            success: false,
            message: "Unable to retrieve TAF forecast right now."
        });
    }
});

// ======================================
// 18. START SERVER
// ======================================

async function startServer() {
    try {
        await initializeDatabase();

        app.listen(PORT, "0.0.0.0", () => {
            console.log(`SkyTrack server running on port ${PORT}`);
            console.log("Authentication APIs are ready.");
        });

    } catch (error) {
        console.error("Unable to start SkyTrack:", error.message);

        await pool.end();
        process.exit(1);
    }
}

startServer();
