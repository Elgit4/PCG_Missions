from pathlib import Path
import colorsys
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
WEB_SRC = ROOT / "web" / "src"
STYLE_FILES = (
    WEB_SRC / "ui-refresh.css",
    WEB_SRC / "production-polish.css",
    WEB_SRC / "mobile-workspace-stability.css",
)


def hex_rgb(value):
    value = value.lstrip("#")
    if len(value) in (3, 4):
        value = "".join(ch * 2 for ch in value[:3])
    elif len(value) in (6, 8):
        value = value[:6]
    else:
        return None
    return tuple(int(value[i:i + 2], 16) / 255 for i in (0, 2, 4))


class WebVisualPolishTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.styles = "\n".join(path.read_text(encoding="utf-8") for path in STYLE_FILES)

    def test_refresh_styles_use_flat_non_purple_palette(self):
        self.assertNotRegex(self.styles, re.compile(r"\b(?:purple|violet|magenta)\b", re.IGNORECASE))
        self.assertNotRegex(self.styles, re.compile(r"(?:linear|radial|conic)-gradient\s*\(", re.IGNORECASE))
        self.assertNotIn("backdrop-filter: blur", self.styles)
        self.assertNotIn("-webkit-backdrop-filter: blur", self.styles)
        for removed_plum in ("#3a202b", "#3a222a", "#2c2028", "#3c252d", "#3a252d"):
            self.assertNotIn(removed_plum, self.styles.casefold())

        purple_colors = []
        for match in re.finditer(r"#([0-9a-fA-F]{3,8})\b", self.styles):
            rgb = hex_rgb(match.group(0))
            if rgb is None:
                continue
            hue, saturation, _value = colorsys.rgb_to_hsv(*rgb)
            degrees = hue * 360
            if 250 <= degrees <= 340 and saturation >= 0.18:
                purple_colors.append(match.group(0))
        self.assertEqual(purple_colors, [], f"Purple-family colors found: {purple_colors}")

    def test_refresh_styles_preserve_dark_mode_responsive_layout_and_reduced_motion(self):
        self.assertIn('html[data-theme="dark"]', self.styles)
        self.assertRegex(self.styles, r"@media\s*\([^)]*max-width")
        self.assertIn("prefers-reduced-motion:reduce", self.styles)
        self.assertIn(":focus-visible", self.styles)

    def test_refresh_layer_is_loaded_after_existing_production_design_system(self):
        main = (WEB_SRC / "main.tsx").read_text(encoding="utf-8")
        imports = (
            'import "../production.css";',
            'import "./ui-refresh.css";',
            'import "./production-polish.css";',
        )
        positions = [main.index(item) for item in imports]
        self.assertEqual(positions, sorted(positions))

    def test_mobile_workspace_uses_document_scroll_compact_header_and_fixed_navigation(self):
        mobile = (WEB_SRC / "mobile-workspace-stability.css").read_text(encoding="utf-8")
        workspace = (WEB_SRC / "components" / "StaffWorkspace.tsx").read_text(encoding="utf-8")
        self.assertIn("@media (max-width: 820px)", mobile)
        self.assertIn("min-height: 100dvh;", mobile)
        self.assertIn("height: auto !important;", mobile)
        self.assertIn("overflow: visible !important;", mobile)
        self.assertIn("grid-template-areas:", mobile)
        self.assertIn("position: sticky !important;", mobile)
        self.assertIn(".cmi-mobile-nav", mobile)
        self.assertIn("position: fixed !important;", mobile)
        self.assertIn("safe-area-inset-bottom", mobile)
        self.assertIn("overscroll-behavior: contain", mobile)
        self.assertIn("width: 100% !important;", mobile)
        self.assertIn("className=\"cmi-mobile-nav\"", workspace)
        self.assertIn("page === \"More\"", workspace)
        self.assertIn("cmi-more-page", workspace)
        self.assertNotIn("className=\"cmi-mobile-more\"", workspace)
        self.assertNotIn("showMobileMore", workspace)
        self.assertNotIn("mobileSidebarOpen", workspace)
        self.assertNotIn("cmi-sidebar-scrim", workspace)
        self.assertNotIn(".cmi-telegram-sidebar.is-mobile-open", mobile)
        self.assertNotIn(".cmi-sidebar-mobile-trigger", mobile)
        self.assertNotIn("backdrop-filter: blur", mobile)
        for effect in ("linear-gradient(", "radial-gradient(", "conic-gradient("):
            self.assertNotIn(effect, mobile)

    def test_mobile_workspace_layer_is_the_last_application_stylesheet(self):
        main = (WEB_SRC / "main.tsx").read_text(encoding="utf-8")
        imports = (
            'import "./styles.css";',
            'import "../production.css";',
            'import "./ui-refresh.css";',
            'import "./production-polish.css";',
            'import "./frontend-system.css";',
            'import "./workspace-layout-polish.css";',
            'import "./sidebar-redesign.css";',
            'import "./mobile-workspace-stability.css";',
        )
        positions = [main.index(item) for item in imports]
        self.assertEqual(positions, sorted(positions))

    def test_staff_facing_workspace_copy_does_not_expose_branch_administration_terms(self):
        paths = (
            WEB_SRC / "components" / "StaffWorkspace.tsx",
            WEB_SRC / "components" / "OperationsWorkspace.tsx",
            WEB_SRC / "components" / "TeamAdministrationWorkspace.tsx",
        )
        source = "\n".join(path.read_text(encoding="utf-8") for path in paths)
        visible_terms = (
            "No active branch access",
            "Branch teams",
            "No event drafts are visible in this branch",
            "No event options are available for this branch",
            "branch time zone",
            "branch administrator",
        )
        for term in visible_terms:
            self.assertNotIn(term.casefold(), source.casefold(), term)



    def test_theme_aware_desktop_sidebar_and_consistent_card_elevation(self):
        mobile = (ROOT / "web/src/mobile-workspace-stability.css").read_text()
        self.assertIn("@media (min-width: 821px)", mobile)
        self.assertIn('html[data-theme="dark"] .cmi-telegram-shell .cmi-telegram-sidebar', mobile)
        self.assertIn("var(--cmi-shadow-panel)", mobile)
        self.assertIn("--cmi-shadow-soft: 0 5px 18px", mobile)
        self.assertIn("html:not([data-theme=\"dark\"])", mobile)
        self.assertIn("grid-template-columns: minmax(0, 1fr) !important", mobile)
        self.assertIn("overflow-x: auto", mobile)

if __name__ == "__main__":
    unittest.main()
