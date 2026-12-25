
const searchInput = document.getElementById("searchInput");
const flightTable = document.getElementById("flightTable");
const noResults = document.getElementById("noResults");

let allAircraft = [];
let selectedAircraftId = null;

const aircraftMarkers = new Map();
const animationFrames = new Map();

const API_URL = "https://skytrack-backend-diw2.onrender.com";
const MAX_ROUTE_POINTS = 500;

let map;
let aircraftLayer;
let routeLayer;
let historyRequestId = 0;

// ==========================================
// BASIC HELPERS
// ==========================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function getAltitude(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return `${Math.round(value).toLocaleString()} m`;
    }

    return value !== undefined && value !== null && value !== ""
        ? escapeHTML(value)
        : "N/A";
}

function getSpeed(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return `${Math.round(value * 3.6)} km/h`;
    }

    return value !== undefined && value !== null && value !== ""
        ? escapeHTML(value)
        : "N/A";
}

function getStatus(plane) {
    return plane.onGround ? "On Ground" : "In Flight";
}

function getHeading(value) {
    const direction = Number(value);

    return value === null || value === undefined ||
        value === "" || !Number.isFinite(direction)
        ? "N/A"
        : `${Math.round(direction)}°`;
}

function getVerticalRate(value) {
    const rate = Number(value);

    return value === null || value === undefined ||
        value === "" || !Number.isFinite(rate)
        ? "N/A"
        : `${rate > 0 ? "+" : ""}${rate.toFixed(2)} m/s`;
}

function setText(id, value) {
    const element = document.getElementById(id);

    if (element) {
        element.textContent = value;
    }
}

// ==========================================
// MAP INITIALIZATION
// ==========================================

if (typeof L !== "undefined") {
    map = L.map("flightMap").setView([22.5, 78.9], 5);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);

    aircraftLayer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
} else {
    console.error("Leaflet library is not loaded!");
}

// ==========================================
// AIRCRAFT ICON
// ==========================================

function createAircraftIcon(direction = 0) {
    const rotation = Number(direction) || 0;

    return L.divIcon({
        className: "aircraft-div-icon",
        html: `
            <div style="
                width:34px;
                height:34px;
                display:flex;
                align-items:center;
                justify-content:center;
                transform:rotate(${rotation}deg);
                filter:drop-shadow(0 0 5px rgba(255,140,0,.9));
            ">
                <svg xmlns="http://www.w3.org/2000/svg"
                    width="30" height="30" viewBox="0 0 24 24">
                    <path
                        d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"
                        fill="#FF8C00"
                        stroke="#7A3500"
                        stroke-width=".6"
                        stroke-linejoin="round"
                    />
                </svg>
            </div>
        `,
        iconSize: [34, 34],
        iconAnchor: [17, 17]
    });
}

// ==========================================
// AIRCRAFT ANIMATION
// ==========================================

function animateAircraft(marker, newLat, newLng) {
    const oldPosition = marker.getLatLng();

    const startLat = oldPosition.lat;
    const startLng = oldPosition.lng;

    const startTime = performance.now();
    const duration = 1200;

    const previousFrame = animationFrames.get(marker);

    if (previousFrame) {
        cancelAnimationFrame(previousFrame);
    }

    function animate(currentTime) {
        const progress = Math.min(
            (currentTime - startTime) / duration,
            1
        );

        marker.setLatLng([
            startLat + (newLat - startLat) * progress,
            startLng + (newLng - startLng) * progress
        ]);

        if (progress < 1) {
            animationFrames.set(marker, requestAnimationFrame(animate));
        } else {
            animationFrames.delete(marker);
        }
    }

    animationFrames.set(marker, requestAnimationFrame(animate));
}

// ==========================================
// AIRCRAFT DETAILS EXPLORER
// ==========================================

function updateAircraftDetails(plane) {
    if (!plane) return;

    setText(
        "aircraftName",
        plane.callsign?.trim() || plane.icao24 || "Unknown Aircraft"
    );

    setText("aircraftIcao", plane.icao24 || "N/A");

    setText("aircraftCountry", plane.country || "N/A");

    setText("aircraftStatus", getStatus(plane));

    const lat = Number(plane.latitude);
    const lng = Number(plane.longitude);

    setText(
        "aircraftLocation",
        Number.isFinite(lat) && Number.isFinite(lng)
            ? `${lat.toFixed(4)}, ${lng.toFixed(4)}`
            : "N/A"
    );

    setText(
        "aircraftAltitude",
        getAltitude(plane.altitudeMeters ?? plane.altitude)
    );

    setText(
        "aircraftSpeed",
        getSpeed(plane.speedMs ?? plane.speed)
    );

    setText("aircraftHeading", getHeading(plane.direction));

    // FIXED: Correct HTML ID
    setText(
        "aircraftVerticalSpeed",
        getVerticalRate(plane.verticalRate)
    );
}

// ==========================================
// DASHBOARD STATISTICS
// ==========================================

function updateStatistics(data, aircraft) {
    const flyingCount = aircraft.filter(p => !p.onGround).length;
    const groundedCount = aircraft.filter(p => p.onGround).length;

    setText("totalAircraft", aircraft.length);
    setText("activeAircraft", flyingCount);
    setText("groundedAircraft", groundedCount);

    setText(
        "lastUpdated",
        data.lastUpdated
            ? new Date(data.lastUpdated).toLocaleTimeString()
            : new Date().toLocaleTimeString()
    );
}

// ==========================================
// FLIGHT HISTORY
// ==========================================

async function updateFlightPath(icao24) {
    if (!icao24 || !routeLayer) return;

    const currentRequest = ++historyRequestId;

    routeLayer.clearLayers();

    try {
        const response = await fetch(
            `${API_URL}/api/flights/${encodeURIComponent(icao24)}/history?limit=${MAX_ROUTE_POINTS}`
        );

        if (!response.ok) {
            throw new Error("Flight history could not be loaded.");
        }

        const data = await response.json();

        if (
            currentRequest !== historyRequestId ||
            selectedAircraftId !== icao24
        ) {
            return;
        }

        if (!data.success || !Array.isArray(data.positions)) {
            console.warn("No flight history available for", icao24);
            return;
        }

        const positions = data.positions
            .filter(point =>
                Number.isFinite(Number(point.latitude)) &&
                Number.isFinite(Number(point.longitude))
            )
            .map(point => [
                Number(point.latitude),
                Number(point.longitude)
            ]);

        if (!positions.length) return;

        if (positions.length > 1) {
            L.polyline(positions, {
                color: "#00d4ff",
                weight: 4,
                opacity: 0.85
            }).addTo(routeLayer);
        }

        L.circleMarker(positions[0], {
            radius: 7,
            color: "#ffffff",
            weight: 2,
            fillColor: "#22c55e",
            fillOpacity: 1
        }).bindPopup("Flight history: Starting point")
            .addTo(routeLayer);

        L.circleMarker(positions[positions.length - 1], {
            radius: 7,
            color: "#ffffff",
            weight: 2,
            fillColor: "#2563eb",
            fillOpacity: 1
        }).bindPopup("Latest recorded position")
            .addTo(routeLayer);

        console.log(`Flight history loaded: ${icao24} | ${positions.length} positions`);

    } catch (error) {
        console.error("Flight history error:", error);
    }
}

// ==========================================
// FLIGHT TABLE
// ==========================================

function renderFlightTable(aircraft) {
    if (!flightTable) return;

    flightTable.innerHTML = aircraft.map(plane => `
        <tr data-icao24="${escapeHTML(plane.icao24)}" style="cursor:pointer;">
            <td>${escapeHTML(plane.callsign || "N/A")}</td>
            <td>${escapeHTML(plane.icao24 || "N/A")}</td>
            <td>${escapeHTML(plane.country || "Unknown")}</td>
            <td>${getAltitude(plane.altitudeMeters ?? plane.altitude)}</td>
            <td>${getSpeed(plane.speedMs ?? plane.speed)}</td>
            <td>${getStatus(plane)}</td>
        </tr>
    `).join("");

    flightTable.querySelectorAll("tr").forEach(row => {
        row.addEventListener("click", () => {
            const plane = allAircraft.find(
                p => p.icao24 === row.dataset.icao24
            );

            if (plane) showAircraftOnMap(plane);
        });
    });

    filterFlightTable();
}

// ==========================================
// SEARCH
// ==========================================

function filterFlightTable() {
    if (!flightTable) return;

    const searchText = searchInput
        ? searchInput.value.trim().toLowerCase()
        : "";

    let visibleCount = 0;

    flightTable.querySelectorAll("tr").forEach(row => {
        const matches = row.textContent.toLowerCase().includes(searchText);

        row.style.display = matches ? "" : "none";

        if (matches) visibleCount++;
    });

    if (noResults) {
        noResults.style.display = visibleCount === 0 ? "block" : "none";
    }
}

if (searchInput) {
    searchInput.addEventListener("input", filterFlightTable);
}

// ==========================================
// SELECT AIRCRAFT
// ==========================================

function showAircraftOnMap(plane) {
    if (!map || !plane) return;

    selectedAircraftId = plane.icao24;

    updateAircraftDetails(plane);

    const lat = Number(plane.latitude);
    const lng = Number(plane.longitude);

    if (Number.isFinite(lat) && Number.isFinite(lng)) {
        map.setView([lat, lng], 7, { animate: true });
    }

    const marker = aircraftMarkers.get(plane.icao24);

    if (marker) marker.openPopup();

    updateFlightPath(plane.icao24);

    const mapElement = document.getElementById("flightMap");

    if (mapElement) {
        mapElement.scrollIntoView({
            behavior: "smooth",
            block: "center"
        });
    }
}

// ==========================================
// UPDATE AIRCRAFT MARKERS
// ==========================================

function updateAircraftMarkers(aircraft) {
    if (!map || !aircraftLayer) return;

    const currentIds = new Set();

    aircraft.forEach(plane => {
        const lat = Number(plane.latitude);
        const lng = Number(plane.longitude);

        if (
            !plane.icao24 ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lng)
        ) return;

        const id = plane.icao24;
        currentIds.add(id);

        let marker = aircraftMarkers.get(id);

        if (!marker) {
            marker = L.marker([lat, lng], {
                icon: createAircraftIcon(plane.direction)
            }).addTo(aircraftLayer);

            marker.on("click", () => {
                const latestPlane = allAircraft.find(
                    item => item.icao24 === id
                );

                if (latestPlane) showAircraftOnMap(latestPlane);
            });

            aircraftMarkers.set(id, marker);

        } else {
            animateAircraft(marker, lat, lng);
            marker.setIcon(createAircraftIcon(plane.direction));
        }

        marker.bindPopup(`
            <b>${escapeHTML(plane.callsign || "Unknown Aircraft")}</b><br>
            ICAO24: ${escapeHTML(id)}<br>
            Country: ${escapeHTML(plane.country || "Unknown")}<br>
            Altitude: ${getAltitude(plane.altitudeMeters ?? plane.altitude)}<br>
            Speed: ${getSpeed(plane.speedMs ?? plane.speed)}<br>
            Status: ${getStatus(plane)}
        `);
    });

    for (const [id, marker] of aircraftMarkers.entries()) {
        if (!currentIds.has(id)) {
            const frame = animationFrames.get(marker);

            if (frame) {
                cancelAnimationFrame(frame);
                animationFrames.delete(marker);
            }

            aircraftLayer.removeLayer(marker);
            aircraftMarkers.delete(id);
        }
    }
}

// ==========================================
// LOAD LIVE AIRCRAFT
// ==========================================

async function loadRealAircraft() {
    try {
        const response = await fetch(`${API_URL}/api/flights`);

        if (!response.ok) {
            throw new Error("Flight API response failed.");
        }

        const data = await response.json();

        if (!data.success || !Array.isArray(data.aircraft)) {
            throw new Error("Invalid flight data received.");
        }

        allAircraft = data.aircraft;

        updateStatistics(data, allAircraft);
        renderFlightTable(allAircraft);
        updateAircraftMarkers(allAircraft);

        if (selectedAircraftId) {
            const selectedPlane = allAircraft.find(
                plane => plane.icao24 === selectedAircraftId
            );

            if (selectedPlane) {
                updateAircraftDetails(selectedPlane);
            }
        }

        console.log("Live aircraft loaded:", allAircraft.length);

    } catch (error) {
        console.error("Flight loading error:", error);
    }
}

loadRealAircraft();
setInterval(loadRealAircraft, 60000);

// ==========================================
// PHASE 02 - WEATHER INTELLIGENCE
// ==========================================

const weatherCities = {
    Ahmedabad: { latitude: 23.0225, longitude: 72.5714 },
    Delhi: { latitude: 28.6139, longitude: 77.2090 },
    Mumbai: { latitude: 19.0760, longitude: 72.8777 },
    Bengaluru: { latitude: 12.9716, longitude: 77.5946 }
};

const weatherCitySelect = document.getElementById("weatherCitySelect");
const weatherRefreshBtn = document.getElementById("weatherRefreshBtn");
const weatherStatus = document.getElementById("weatherStatus");

let weatherRequestId = 0;

function weatherElement(id) {
    return document.getElementById(id);
}

function weatherCodeDescription(code) {
    const conditions = {
        0: ["Clear sky", "☀"],
        1: ["Mainly clear", "🌤"],
        2: ["Partly cloudy", "⛅"],
        3: ["Overcast", "☁"],
        45: ["Fog", "🌫"],
        48: ["Depositing rime fog", "🌫"],
        51: ["Light drizzle", "🌦"],
        53: ["Moderate drizzle", "🌦"],
        55: ["Dense drizzle", "🌧"],
        61: ["Slight rain", "🌧"],
        63: ["Moderate rain", "🌧"],
        65: ["Heavy rain", "🌧"],
        71: ["Slight snowfall", "❄"],
        73: ["Moderate snowfall", "❄"],
        75: ["Heavy snowfall", "❄"],
        80: ["Rain showers", "🌦"],
        81: ["Moderate showers", "🌧"],
        82: ["Violent showers", "⛈"],
        95: ["Thunderstorm", "⛈"],
        96: ["Thunderstorm with hail", "⛈"],
        99: ["Heavy thunderstorm with hail", "⛈"]
    };

    return conditions[code] || ["Unknown conditions", "🌤"];
}

function getWindDirection(degrees) {
    if (degrees === null || degrees === undefined) return "--";

    const directions = [
        "N", "NNE", "NE", "ENE",
        "E", "ESE", "SE", "SSE",
        "S", "SSW", "SW", "WSW",
        "W", "WNW", "NW", "NNW"
    ];

    return directions[Math.round(degrees / 22.5) % 16];
}

function formatWeatherNumber(value, suffix = "") {
    if (value === null || value === undefined ||
        !Number.isFinite(Number(value))) return "--";

    return `${Math.round(Number(value))}${suffix}`;
}

function formatForecastDay(dateString) {
    return new Date(dateString + "T12:00:00").toLocaleDateString(
        "en-IN",
        { weekday: "short" }
    );
}

function displayWeatherForecast(daily) {
    const container = weatherElement("weatherForecast");

    if (!container || !daily || !Array.isArray(daily.time)) return;

    container.innerHTML = "";

    daily.time.forEach((date, index) => {
        const condition = weatherCodeDescription(daily.weather_code[index]);

        const card = document.createElement("article");
        card.className = "weather-forecast-card";

        const day = document.createElement("div");
        day.className = "forecast-day";
        day.textContent = formatForecastDay(date);

        const icon = document.createElement("div");
        icon.className = "forecast-icon";
        icon.textContent = condition[1];

        const temperature = document.createElement("div");
        temperature.className = "forecast-temp";
        temperature.textContent =
            `${Math.round(daily.temperature_2m_max[index])}°C`;

        const range = document.createElement("div");
        range.className = "forecast-range";
        range.textContent =
            `Low ${Math.round(daily.temperature_2m_min[index])}°C`;

        card.append(day, icon, temperature, range);
        container.appendChild(card);
    });
}

async function loadWeather(cityName) {
    const city = weatherCities[cityName];

    if (!city) return;

    const requestId = ++weatherRequestId;

    if (weatherStatus) {
        weatherStatus.textContent = `Loading weather for ${cityName}...`;
    }

    if (weatherRefreshBtn) weatherRefreshBtn.disabled = true;

    try {
        const url =
            "https://api.open-meteo.com/v1/forecast" +
            `?latitude=${city.latitude}` +
            `&longitude=${city.longitude}` +
            "&current=temperature_2m,relative_humidity_2m," +
            "apparent_temperature,is_day,precipitation," +
            "weather_code,pressure_msl,wind_speed_10m," +
            "wind_direction_10m,wind_gusts_10m,visibility" +
            "&daily=weather_code,temperature_2m_max," +
            "temperature_2m_min" +
            "&forecast_days=5&timezone=Asia%2FKolkata";

        const response = await fetch(url);

        if (!response.ok) {
            throw new Error(`Weather API error: ${response.status}`);
        }

        const data = await response.json();

        if (requestId !== weatherRequestId) return;

        if (!data.current) {
            throw new Error("Weather information unavailable.");
        }

        const current = data.current;
        const condition = weatherCodeDescription(current.weather_code);

        setText("weatherLocationName", cityName.toUpperCase());
        setText("weatherTemperature", Math.round(current.temperature_2m));
        setText("weatherCondition", condition[0]);
        setText("weatherConditionIcon", condition[1]);

        setText(
            "weatherUpdatedAt",
            current.time
                ? current.time.replace("T", " ") + " IST"
                : "Latest available"
        );

        setText(
            "weatherHumidity",
            formatWeatherNumber(current.relative_humidity_2m, "%")
        );

        setText("weatherPressure", formatWeatherNumber(current.pressure_msl));

        setText(
            "weatherWindSpeed",
            formatWeatherNumber(current.wind_speed_10m)
        );

        setText(
            "weatherWindDirection",
            getWindDirection(current.wind_direction_10m)
        );

        setText(
            "weatherWindGust",
            formatWeatherNumber(current.wind_gusts_10m)
        );

        setText(
            "weatherVisibility",
            formatWeatherNumber(current.visibility / 1000)
        );

        setText(
            "weatherPrecipitation",
            formatWeatherNumber(current.precipitation)
        );

        displayWeatherForecast(data.daily);

        if (weatherStatus) {
            weatherStatus.textContent =
                `Weather successfully loaded for ${cityName}.`;
        }

        console.log("SkyTrack weather loaded:", cityName, data);

    } catch (error) {
        if (requestId !== weatherRequestId) return;

        console.error("Weather loading error:", error);

        if (weatherStatus) {
            weatherStatus.textContent =
                "Unable to load weather. Check your internet connection.";
        }

    } finally {
        if (requestId === weatherRequestId && weatherRefreshBtn) {
            weatherRefreshBtn.disabled = false;
        }
    }
}

// ==========================================
// PHASE 03 - METAR
// ==========================================

const metarAirports = {
    Ahmedabad: "VAAH",
    Delhi: "VIDP",
    Mumbai: "VABB",
    Bengaluru: "VOBL"
};

let metarRequestId = 0;

function createMetarPanel() {
    const weatherPanel = document.querySelector(".weather-panel");

    if (!weatherPanel || document.getElementById("metarPanel")) return;

    const panel = document.createElement("div");

    panel.id = "metarPanel";
    panel.className = "metar-panel";

    panel.innerHTML = `
        <div class="metar-heading">
            <div>
                <div class="eyebrow">AVIATION WEATHER OBSERVATION</div>
                <h2>Live METAR Report</h2>
                <p id="metarAirportName">Airport observation</p>
            </div>
            <button id="metarRefreshBtn" type="button">↻ REFRESH METAR</button>
        </div>

        <div id="metarStatus" role="status">Loading aviation weather...</div>

        <div class="metar-grid">
            <article class="metar-card"><span>AIRPORT CODE</span><strong id="metarAirportCode">--</strong></article>
            <article class="metar-card"><span>TEMPERATURE</span><strong id="metarTemperature">--</strong></article>
            <article class="metar-card"><span>DEW POINT</span><strong id="metarDewPoint">--</strong></article>
            <article class="metar-card"><span>WIND</span><strong id="metarWind">--</strong></article>
            <article class="metar-card"><span>VISIBILITY</span><strong id="metarVisibility">--</strong></article>
            <article class="metar-card"><span>ALTIMETER</span><strong id="metarAltimeter">--</strong></article>
            <article class="metar-card"><span>FLIGHT CATEGORY</span><strong id="metarFlightCategory">--</strong></article>
            <article class="metar-card"><span>OBSERVATION TIME</span><strong id="metarObservationTime">--</strong></article>
        </div>

        <div class="metar-raw-section">
            <span>RAW METAR REPORT</span>
            <p id="metarRawReport">Waiting for report...</p>
        </div>

        <p class="metar-source">
            Source: AviationWeather.gov · Official METAR observations
        </p>
    `;

    const disclaimer = weatherPanel.querySelector(".weather-disclaimer");

    if (disclaimer) {
        weatherPanel.insertBefore(panel, disclaimer);
    } else {
        weatherPanel.appendChild(panel);
    }
}

function metarValue(value, suffix = "") {
    return value === null || value === undefined || value === ""
        ? "--"
        : `${value}${suffix}`;
}

async function loadMetar(cityName) {
    const airportCode = metarAirports[cityName];

    if (!airportCode) return;

    createMetarPanel();

    const requestId = ++metarRequestId;
    const status = document.getElementById("metarStatus");
    const button = document.getElementById("metarRefreshBtn");

    if (status) status.textContent = `Fetching METAR for ${cityName}...`;
    if (button) button.disabled = true;

    try {
        const response = await fetch(
            `${API_URL}/api/weather/metar?airport=${airportCode}`
        );

        const data = await response.json();

        if (requestId !== metarRequestId) return;

        if (!response.ok || !data.success || !data.metar) {
            throw new Error(data.message || "METAR report unavailable.");
        }

        const report = data.metar;

        setText("metarAirportName", `${cityName} Airport`);
        setText("metarAirportCode", airportCode);
        setText("metarTemperature", metarValue(report.temp, " °C"));
        setText("metarDewPoint", metarValue(report.dewp, " °C"));

        let windText = "--";

        if (report.wspd !== undefined && report.wspd !== null) {
            const direction =
                report.wdir === undefined || report.wdir === null ||
                report.wdir === "VRB"
                    ? "Variable"
                    : `${report.wdir}°`;

            windText = `${direction} / ${report.wspd} kt`;

            if (report.wgst !== undefined && report.wgst !== null) {
                windText += ` (Gust ${report.wgst} kt)`;
            }
        }

        setText("metarWind", windText);
        setText("metarVisibility", metarValue(report.visib, " SM"));
        setText("metarAltimeter", metarValue(report.altim, " inHg"));
        setText("metarFlightCategory", metarValue(report.fltCat));

        setText(
            "metarObservationTime",
            report.reportTime
                ? new Date(report.reportTime).toLocaleString("en-IN")
                : "--"
        );

        setText(
            "metarRawReport",
            report.rawOb || "Raw report not available."
        );

        if (status) {
            status.textContent =
                `Latest METAR observation received for ${cityName}.`;
        }

        console.log("SkyTrack METAR loaded:", data);

    } catch (error) {
        if (requestId !== metarRequestId) return;

        console.error("METAR loading error:", error);

        if (status) {
            status.textContent = `METAR unavailable: ${error.message}`;
        }

    } finally {
        if (requestId === metarRequestId && button) {
            button.disabled = false;
        }
    }
}

// ==========================================
// PHASE 03 - TAF
// ==========================================

let tafRequestId = 0;

function createTafPanel() {
    const weatherPanel = document.querySelector(".weather-panel");

    if (!weatherPanel || document.getElementById("tafPanel")) return;

    const panel = document.createElement("div");

    panel.id = "tafPanel";
    panel.className = "metar-panel";

    panel.innerHTML = `
        <div class="metar-heading">
            <div>
                <div class="eyebrow">AVIATION WEATHER FORECAST</div>
                <h2>Terminal Aerodrome Forecast</h2>
                <p id="tafAirportName">Airport forecast</p>
            </div>
            <button id="tafRefreshBtn" type="button">↻ REFRESH TAF</button>
        </div>

        <div id="tafStatus" role="status">Loading airport forecast...</div>

        <div class="metar-grid">
            <article class="metar-card"><span>AIRPORT CODE</span><strong id="tafAirportCode">--</strong></article>
            <article class="metar-card"><span>ISSUE TIME</span><strong id="tafIssueTime">--</strong></article>
            <article class="metar-card"><span>VALID FROM</span><strong id="tafValidFrom">--</strong></article>
            <article class="metar-card"><span>VALID UNTIL</span><strong id="tafValidTo">--</strong></article>
            <article class="metar-card"><span>WIND FORECAST</span><strong id="tafWind">--</strong></article>
            <article class="metar-card"><span>VISIBILITY</span><strong id="tafVisibility">--</strong></article>
            <article class="metar-card"><span>CLOUD CONDITIONS</span><strong id="tafClouds">--</strong></article>
            <article class="metar-card"><span>WEATHER CONDITIONS</span><strong id="tafWeather">--</strong></article>
        </div>

        <div class="metar-raw-section">
            <span>RAW TAF FORECAST</span>
            <p id="tafRawReport">Waiting for forecast...</p>
        </div>

        <p class="metar-source">
            Source: AviationWeather.gov · Terminal Aerodrome Forecast
        </p>
    `;

    const disclaimer = weatherPanel.querySelector(".weather-disclaimer");

    if (disclaimer) {
        weatherPanel.insertBefore(panel, disclaimer);
    } else {
        weatherPanel.appendChild(panel);
    }
}

function formatTafDate(value) {
    if (value === null || value === undefined || value === "") return "--";

    const date =
        typeof value === "number" || /^\d+$/.test(String(value))
            ? new Date(Number(value) * 1000)
            : new Date(value);

    return Number.isNaN(date.getTime())
        ? String(value)
        : date.toLocaleString("en-IN", {
            dateStyle: "medium",
            timeStyle: "short"
        });
}

function tafValue(value, suffix = "") {
    return value === null || value === undefined || value === ""
        ? "--"
        : `${value}${suffix}`;
}

function formatTafClouds(clouds) {
    if (!Array.isArray(clouds) || clouds.length === 0) {
        return "Not reported";
    }

    return clouds.map(cloud => {
        const coverage = cloud.cover || "Unknown";

        if (coverage === "NSC") {
            return "NSC - No significant clouds";
        }

        const altitude =
            cloud.base !== null && cloud.base !== undefined
                ? `${cloud.base} ft`
                : "Height unavailable";

        return `${coverage} - ${altitude}`;
    }).join(" | ");
}

async function loadTaf(cityName) {
    const airportCode = metarAirports[cityName];

    if (!airportCode) return;

    createTafPanel();

    const requestId = ++tafRequestId;
    const status = document.getElementById("tafStatus");
    const button = document.getElementById("tafRefreshBtn");

    if (status) {
        status.textContent = `Fetching TAF forecast for ${cityName}...`;
    }

    if (button) button.disabled = true;

    try {
        const response = await fetch(
            `${API_URL}/api/weather/taf?airport=${airportCode}`
        );

        const data = await response.json();

        if (requestId !== tafRequestId) return;

        if (!response.ok || !data.success || !data.taf) {
            throw new Error(data.message || "TAF forecast unavailable.");
        }

        const report = data.taf;

        const forecast =
            Array.isArray(report.fcsts) && report.fcsts.length > 0
                ? report.fcsts[0]
                : report;

        setText("tafAirportName", `${cityName} Airport`);
        setText("tafAirportCode", airportCode);
        setText("tafIssueTime", formatTafDate(report.issueTime));
        setText("tafValidFrom", formatTafDate(report.validTimeFrom));
        setText("tafValidTo", formatTafDate(report.validTimeTo));

        let wind = "--";

        if (forecast.wspd !== undefined && forecast.wspd !== null) {
            const direction =
                forecast.wdir === "VRB"
                    ? "Variable"
                    : tafValue(forecast.wdir, "°");

            wind = `${direction} / ${forecast.wspd} kt`;

            if (forecast.wgst !== undefined && forecast.wgst !== null) {
                wind += ` (Gust ${forecast.wgst} kt)`;
            }
        }

        setText("tafWind", wind);
        setText("tafVisibility", tafValue(forecast.visib, " SM"));
        setText("tafClouds", formatTafClouds(forecast.clouds));

        setText(
            "tafWeather",
            forecast.wxString || "No significant weather reported"
        );

        setText(
            "tafRawReport",
            report.rawTAF || "Raw TAF report not available."
        );

        if (status) {
            status.textContent =
                `TAF forecast successfully received for ${cityName}.`;
        }

        console.log("SkyTrack TAF loaded:", data);

    } catch (error) {
        if (requestId !== tafRequestId) return;

        console.error("TAF loading error:", error);

        if (status) {
            status.textContent = `TAF unavailable: ${error.message}`;
        }

    } finally {
        if (requestId === tafRequestId && button) {
            button.disabled = false;
        }
    }
}

// ==========================================
// WEATHER EVENT LISTENERS
// ==========================================

if (weatherCitySelect) {
    weatherCitySelect.addEventListener("change", () => {
        const city = weatherCitySelect.value;

        loadWeather(city);
        loadMetar(city);
        loadTaf(city);
    });
}

if (weatherRefreshBtn) {
    weatherRefreshBtn.addEventListener("click", () => {
        loadWeather(weatherCitySelect?.value || "Ahmedabad");
    });
}

document.addEventListener("click", event => {
    if (event.target.closest("#metarRefreshBtn")) {
        loadMetar(weatherCitySelect?.value || "Ahmedabad");
    }

    if (event.target.closest("#tafRefreshBtn")) {
        loadTaf(weatherCitySelect?.value || "Ahmedabad");
    }
});

// ==========================================
// INITIALIZE WEATHER PANELS
// ==========================================

createMetarPanel();
createTafPanel();

const initialWeatherCity = weatherCitySelect?.value || "Ahmedabad";

loadWeather(initialWeatherCity);
loadMetar(initialWeatherCity);
loadTaf(initialWeatherCity);

// ==========================================
// INTERACTIVE AVIATION KNOWLEDGE HUB
// ==========================================

const aviationKnowledge = [
    {
        category: "SURVEILLANCE TECHNOLOGY",
        title: "ADS-B Technology",
        summary: "Automatic Dependent Surveillance-Broadcast (ADS-B) allows equipped aircraft to broadcast information about their position and movement.",
        points: [
            "Automatic: Aircraft systems transmit information automatically.",
            "Dependent: Position information generally comes from onboard navigation systems such as GNSS.",
            "Surveillance: Broadcast information can include identity, position, altitude and velocity.",
            "ICAO24: A unique 24-bit aircraft address.",
            "SkyTrack connection: Uses aircraft state data supplied by OpenSky Network."
        ],
        note: "Coverage depends on aircraft equipment, receiver availability and data-provider coverage."
    },
    {
        category: "AIR TRAFFIC SURVEILLANCE",
        title: "Radar Systems",
        summary: "Radar systems help air traffic services detect and monitor aircraft.",
        points: [
            "Primary Surveillance Radar detects objects using reflected radio signals.",
            "Secondary Surveillance Radar communicates with aircraft transponders.",
            "Mode A provides an aircraft identification code.",
            "Mode C provides pressure altitude information.",
            "Mode S supports selective aircraft interrogation.",
            "Radar and ADS-B use different surveillance technologies."
        ],
        note: "Radar coverage and surveillance capabilities vary by location and equipment."
    },
    {
        category: "AVIATION COMMUNICATION",
        title: "Aircraft Communications",
        summary: "Aircraft communications connect pilots, air traffic controllers and aviation ground services.",
        points: [
            "VHF Radio: Commonly used for air-to-ground voice communication.",
            "ATC Communication: Used for clearances, instructions and traffic information.",
            "HF Communication: Supports long-range communication.",
            "ACARS: Supports digital messages between aircraft and ground systems.",
            "CPDLC: Allows certain ATC messages to be exchanged digitally."
        ],
        note: "Communication systems have different purposes, ranges and operational requirements."
    },
    {
        category: "AIRPORT TECHNOLOGY",
        title: "Airport Automation",
        summary: "Modern airports use digital systems to coordinate aircraft movements, passenger services, baggage handling and operations.",
        points: [
            "Airport Operations Database organizes operational information.",
            "Baggage Handling Systems automate baggage movement and sorting.",
            "Passenger Processing includes self-service check-in and boarding.",
            "A-SMGCS supports monitoring and management of airport surface movement.",
            "Digital Airport Management connects operational systems."
        ],
        note: "Airport automation systems vary depending on infrastructure and operational requirements."
    },
    {
        category: "NEXT-GENERATION FLIGHT",
        title: "Drones & UTM",
        summary: "Unmanned Aircraft System Traffic Management helps coordinate drone operations and low-altitude airspace.",
        points: [
            "UAS: An unmanned aircraft and its associated control components.",
            "Remote Identification: Makes certain drone identification information available.",
            "UTM: Coordinates drone operations and relevant airspace information.",
            "Geofencing: Helps restrict operations in defined areas.",
            "Applications include surveying, agriculture and inspection."
        ],
        note: "Drone operations must follow applicable aviation regulations and local airspace restrictions."
    },
    {
        category: "AVIATION INTELLIGENCE",
        title: "AI in Aviation",
        summary: "Artificial Intelligence can help aviation organizations analyze data, identify patterns and support operational decisions.",
        points: [
            "Predictive Maintenance: Identifies patterns related to maintenance needs.",
            "Flight Optimization: Supports fuel-efficient operational planning.",
            "Weather Analysis: Helps analyze weather patterns.",
            "Computer Vision: Can support aircraft inspection.",
            "Delay Analysis: Identifies factors associated with flight delays.",
            "SkyTrack future scope: Flight activity analytics and weather insights."
        ],
        note: "AI outputs require validation and should not replace certified aviation systems."
    }
];

const knowledgeCards = document.querySelectorAll(".knowledge-card");

const knowledgeModal = document.createElement("div");

knowledgeModal.className = "knowledge-modal";
knowledgeModal.id = "knowledgeModal";

knowledgeModal.setAttribute("role", "dialog");
knowledgeModal.setAttribute("aria-modal", "true");
knowledgeModal.setAttribute("aria-labelledby", "knowledgeModalTitle");
knowledgeModal.setAttribute("aria-hidden", "true");

knowledgeModal.innerHTML = `
    <div class="knowledge-modal-window">

        <button type="button"
            class="knowledge-modal-close"
            id="knowledgeModalClose"
            aria-label="Close details">×</button>

        <div class="knowledge-modal-category"
            id="knowledgeModalCategory"></div>

        <h2 id="knowledgeModalTitle"></h2>

        <p class="knowledge-modal-summary"
            id="knowledgeModalSummary"></p>

        <h3>Key Concepts & Information</h3>

        <ul class="knowledge-modal-points"
            id="knowledgeModalPoints"></ul>

        <div class="knowledge-modal-note"
            id="knowledgeModalNote"></div>

        <div class="knowledge-modal-footer">
            <button type="button"
                class="knowledge-modal-done"
                id="knowledgeModalDone">
                CLOSE DETAILS
            </button>
        </div>

    </div>
`;

document.body.appendChild(knowledgeModal);

let lastKnowledgeCard = null;

function openKnowledgeModal(index) {
    const information = aviationKnowledge[index];

    if (!information) return;

    lastKnowledgeCard = knowledgeCards[index];

    setText("knowledgeModalCategory", information.category);
    setText("knowledgeModalTitle", information.title);
    setText("knowledgeModalSummary", information.summary);
    setText("knowledgeModalNote", information.note);

    const pointsContainer = document.getElementById("knowledgeModalPoints");

    pointsContainer.innerHTML = "";

    information.points.forEach(point => {
        const item = document.createElement("li");
        item.textContent = point;
        pointsContainer.appendChild(item);
    });

    knowledgeModal.classList.add("is-open");
    knowledgeModal.setAttribute("aria-hidden", "false");

    document.body.style.overflow = "hidden";

    document.getElementById("knowledgeModalClose").focus();
}

function closeKnowledgeModal() {
    knowledgeModal.classList.remove("is-open");
    knowledgeModal.setAttribute("aria-hidden", "true");

    document.body.style.overflow = "";

    if (lastKnowledgeCard) {
        lastKnowledgeCard.focus();
    }
}

knowledgeCards.forEach((card, index) => {
    if (!aviationKnowledge[index]) return;

    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");

    card.setAttribute(
        "aria-label",
        `Explore ${aviationKnowledge[index].title} details`
    );

    const action = document.createElement("span");
    action.className = "knowledge-action";
    action.textContent = "EXPLORE DETAILS ↗";

    card.appendChild(action);

    card.addEventListener("click", () => {
        openKnowledgeModal(index);
    });

    card.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openKnowledgeModal(index);
        }
    });
});

document.getElementById("knowledgeModalClose")
    .addEventListener("click", closeKnowledgeModal);

document.getElementById("knowledgeModalDone")
    .addEventListener("click", closeKnowledgeModal);

knowledgeModal.addEventListener("click", event => {
    if (event.target === knowledgeModal) {
        closeKnowledgeModal();
    }
});

document.addEventListener("keydown", event => {
    if (
        event.key === "Escape" &&
        knowledgeModal.classList.contains("is-open")
    ) {
        closeKnowledgeModal();
    }
});

console.log("SkyTrack Interactive Aviation Knowledge Hub loaded!");
console.log("SkyTrack Aircraft Details Explorer initialized!");
