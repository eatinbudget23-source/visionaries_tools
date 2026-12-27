<?php
/**
 * Plugin Name:       Visionaries AI Studio Dashboard
 * Description:       Opens your Visionaries AI Studio dashboard inside the WordPress admin. For your own site only. Client websites need Visionaries AI Assistant instead.
 * Version:           1.1.0
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Author:            Visionaries AI
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       visionaries-ai-studio
 *
 * The dashboard is the same one that runs on its own address, bundled in the app folder. It keeps
 * its own sign-in, and WordPress never sees the password, a key or any customer data.
 *
 * @package VisionariesAiStudio
 */

defined( 'ABSPATH' ) || exit;

add_action(
	'admin_menu',
	static function () {
		$hook = add_menu_page(
			__( 'AI Studio', 'visionaries-ai-studio' ),
			__( 'AI Studio', 'visionaries-ai-studio' ),
			'manage_options',
			'visionaries-ai-studio',
			'visionaries_ai_studio_page',
			'dashicons-screenoptions',
			3
		);
		add_action( "load-$hook", 'visionaries_ai_studio_prepare' );
	}
);

/**
 * Gives the dashboard the whole work area. Notices from other plugins stay on the other admin pages.
 */
function visionaries_ai_studio_prepare() {
	add_action(
		'in_admin_header',
		static function () {
			remove_all_actions( 'admin_notices' );
			remove_all_actions( 'all_admin_notices' );
		},
		PHP_INT_MAX
	);
	add_action(
		'admin_head',
		static function () {
			echo '<style>
				.auto-fold #wpcontent, #wpcontent { padding-left: 0; }
				#wpbody-content { padding-bottom: 0; }
				#wpfooter, #screen-meta-links { display: none; }
				.visionaries-ai-studio { display: flex; flex-direction: column; height: calc(100vh - var(--wp-admin--admin-bar--height, 32px)); }
				.visionaries-ai-studio p { margin: 0; padding: 8px 16px; text-align: right; background: #fff; border-bottom: 1px solid #dcdcde; }
				.visionaries-ai-studio iframe { flex: 1; width: 100%; border: 0; background: #fff; }
			</style>';
		}
	);
}

/**
 * Prints the admin page.
 */
function visionaries_ai_studio_page() {
	$url = plugins_url( 'app/index.html', __FILE__ );
	printf(
		'<div class="visionaries-ai-studio"><p><a href="%1$s" target="_blank" rel="noopener">%2$s</a></p><iframe src="%1$s" title="%3$s" allow="clipboard-write"></iframe></div>',
		esc_url( $url ),
		esc_html__( 'Open in a full window', 'visionaries-ai-studio' ),
		esc_attr__( 'Visionaries AI Studio dashboard', 'visionaries-ai-studio' )
	);
}
