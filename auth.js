
const API_URL = "https://skytrack-backend-diw2.onrender.com";

// ======================================
// COMMON AUTHENTICATION HELPERS
// ======================================

function saveUserSession(data) {
    localStorage.removeItem("skytrackToken");
    sessionStorage.removeItem("skytrackToken");
    localStorage.removeItem("skytrackUser");
    sessionStorage.removeItem("skytrackUser");

    localStorage.setItem("skytrackToken", data.token);
    localStorage.setItem("skytrackUser", JSON.stringify(data.user));
}

function showMessage(message, type = "error") {
    const authMessage = document.getElementById("authMessage");

    if (!authMessage) return;

    authMessage.textContent = message;
    authMessage.className = `auth-message ${type}`;
}

function setPasswordToggle(buttonId, inputId) {
    const button = document.getElementById(buttonId);
    const input = document.getElementById(inputId);

    if (!button || !input) return;

    button.addEventListener("click", () => {
        const isPassword = input.type === "password";
        input.type = isPassword ? "text" : "password";
        button.textContent = isPassword ? "Hide" : "Show";
    });
}

// ======================================
// LOGIN PAGE
// ======================================

const loginForm = document.getElementById("loginForm");

if (loginForm) {
    const emailInput = document.getElementById("email");
    const passwordInput = document.getElementById("password");
    const loginButton = document.getElementById("loginButton");
    const loginButtonText = document.getElementById("loginButtonText");
    const rememberMe = document.getElementById("rememberMe");

    setPasswordToggle("togglePassword", "password");

    loginForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const email = emailInput.value.trim();
        const password = passwordInput.value;

        showMessage("");

        loginButton.disabled = true;
        loginButtonText.textContent = "Signing in...";

        try {
            const response = await fetch(`${API_URL}/api/auth/login`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ email, password })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || "Login failed.");
            }

            localStorage.removeItem("skytrackToken");
            localStorage.removeItem("skytrackUser");
            sessionStorage.removeItem("skytrackToken");
            sessionStorage.removeItem("skytrackUser");

            const storage = rememberMe.checked
                ? localStorage
                : sessionStorage;

            storage.setItem("skytrackToken", data.token);
            storage.setItem("skytrackUser", JSON.stringify(data.user));

            showMessage("Login successful! Opening SkyTrack...", "success");
            loginButtonText.textContent = "Success!";

            window.location.href = "index.html#dashboard";

        } catch (error) {
            showMessage(error.message);
            loginButton.disabled = false;
            loginButtonText.textContent = "Sign In";
        }
    });
}

// ======================================
// SIGN UP PAGE
// ======================================

const signupForm = document.getElementById("signupForm");

if (signupForm) {
    const nameInput = document.getElementById("signupName");
    const emailInput = document.getElementById("signupEmail");
    const passwordInput = document.getElementById("signupPassword");
    const confirmPasswordInput = document.getElementById("confirmPassword");

    const signupButton = document.getElementById("signupButton");
    const signupButtonText = document.getElementById("signupButtonText");

    setPasswordToggle("toggleSignupPassword", "signupPassword");
    setPasswordToggle("toggleConfirmPassword", "confirmPassword");

    signupForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const name = nameInput.value.trim();
        const email = emailInput.value.trim();
        const password = passwordInput.value;
        const confirmPassword = confirmPasswordInput.value;

        showMessage("");

        if (password.length < 8) {
            showMessage("Password must contain at least 8 characters.");
            return;
        }

        if (password !== confirmPassword) {
            showMessage("Passwords do not match.");
            return;
        }

        signupButton.disabled = true;
        signupButtonText.textContent = "Creating account...";

        try {
            const response = await fetch(`${API_URL}/api/auth/signup`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ name, email, password })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || "Unable to create account.");
            }

            saveUserSession(data);

            showMessage(
                "Account created successfully! Opening SkyTrack...",
                "success"
            );

            signupButtonText.textContent = "Account Created!";
            window.location.href = "index.html#dashboard";

        } catch (error) {
            showMessage(error.message);
            signupButton.disabled = false;
            signupButtonText.textContent = "Create Account";
        }
    });
}

// ======================================
// FORGOT PASSWORD PAGE
// ======================================

const forgotPasswordForm = document.getElementById("forgotPasswordForm");

if (forgotPasswordForm) {
    const emailInput = document.getElementById("forgotEmail");
    const submitButton = document.getElementById("forgotButton");
    const buttonText = document.getElementById("forgotButtonText");

    forgotPasswordForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        showMessage("");

        submitButton.disabled = true;
        buttonText.textContent = "Sending recovery link...";

        try {
            const response = await fetch(
                `${API_URL}/api/auth/forgot-password`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        email: emailInput.value.trim()
                    })
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || "Unable to send recovery email.");
            }

            showMessage(
                "If an account exists for this email, a password recovery link has been sent. Check your inbox and Spam folder.",
                "success"
            );

            forgotPasswordForm.reset();

        } catch (error) {
            showMessage(error.message);
        } finally {
            submitButton.disabled = false;
            buttonText.textContent = "Send Recovery Link";
        }
    });
}

// ======================================
// RESET PASSWORD PAGE
// ======================================

const resetPasswordForm = document.getElementById("resetPasswordForm");

if (resetPasswordForm) {
    const newPasswordInput = document.getElementById("newPassword");
    const confirmPasswordInput = document.getElementById("confirmNewPassword");

    const resetButton = document.getElementById("resetButton");
    const resetButtonText = document.getElementById("resetButtonText");

    setPasswordToggle("toggleNewPassword", "newPassword");
    setPasswordToggle("toggleConfirmNewPassword", "confirmNewPassword");

    const resetToken = new URLSearchParams(window.location.search).get("token");

    if (!resetToken) {
        showMessage("Invalid recovery link. Please request a new one.");
        resetButton.disabled = true;
    }

    resetPasswordForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        showMessage("");

        const password = newPasswordInput.value;
        const confirmPassword = confirmPasswordInput.value;

        if (!resetToken) {
            showMessage("Invalid recovery link. Please request a new one.");
            return;
        }

        if (password.length < 8 || password.length > 128) {
            showMessage("Password must contain 8 to 128 characters.");
            return;
        }

        if (password !== confirmPassword) {
            showMessage("Passwords do not match.");
            return;
        }

        resetButton.disabled = true;
        resetButtonText.textContent = "Updating password...";

        try {
            const response = await fetch(
                `${API_URL}/api/auth/reset-password`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        token: resetToken,
                        password
                    })
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || "Password reset failed.");
            }

            showMessage(
                "Password updated successfully! Redirecting to login...",
                "success"
            );

            resetButtonText.textContent = "Password Updated!";

            setTimeout(() => {
                window.location.href = "login.html";
            }, 1800);

        } catch (error) {
            showMessage(error.message);
            resetButton.disabled = false;
            resetButtonText.textContent = "Reset Password";
        }
    });
}
