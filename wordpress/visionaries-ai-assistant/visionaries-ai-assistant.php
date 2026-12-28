<?php
/**
 * Plugin Name:       Visionaries AI Assistant
 * Description:       Adds your Visionaries AI chat assistant to your website. Answers, chats and knowledge stay in your Visionaries AI Studio account.
 * Version:           1.0.0
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Author:            Visionaries AI
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       visionaries-ai-assistant
 *
 * @package VisionariesAiAssistant
 */

defined( 'ABSPATH' ) || exit;

define( 'VISIONARIES_AI_VERSION', '1.0.0' );
define( 'VISIONARIES_AI_FILE', __FILE__ );
if ( ! defined( 'VISIONARIES_AI_API' ) ) {
	// Set this in wp-config.php to use another Visionaries AI Studio server.
	define( 'VISIONARIES_AI_API', 'https://paxbmkdxjzbodcopsdkp.supabase.co/functions/v1/studio' );
}

require_once __DIR__ . '/includes/class-visionaries-ai-chat.php';
require_once __DIR__ . '/includes/class-visionaries-ai-settings.php';

Visionaries_Ai_Chat::init();
if ( is_admin() ) {
	Visionaries_Ai_Settings::init();
}

add_action(
	'elementor/widgets/register',
	static function ( $widgets_manager ) {
		require_once __DIR__ . '/includes/class-visionaries-ai-elementor-widget.php';
		$widgets_manager->register( new Visionaries_Ai_Elementor_Widget() );
	}
);

// The plugin never touches orders, so it works with WooCommerce's newer order storage.
add_action(
	'before_woocommerce_init',
	static function () {
		if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', VISIONARIES_AI_FILE, true );
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', VISIONARIES_AI_FILE, true );
		}
	}
);
