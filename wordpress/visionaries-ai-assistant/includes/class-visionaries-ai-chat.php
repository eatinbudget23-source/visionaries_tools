<?php
/**
 * Shows the chat on the website.
 *
 * @package VisionariesAiAssistant
 */

defined( 'ABSPATH' ) || exit;

/** The floating chat button and the [visionaries_chat] shortcode. */
class Visionaries_Ai_Chat {

	const OPTION = 'visionaries_ai_assistant';

	/**
	 * Whether this page already has a chat inside its content.
	 *
	 * @var bool
	 */
	private static $inline = false;

	/** Connects the hooks. */
	public static function init() {
		add_shortcode( 'visionaries_chat', array( __CLASS__, 'shortcode' ) );
		add_action( 'wp_footer', array( __CLASS__, 'footer' ) );
	}

	/** Saved settings with defaults filled in. */
	public static function settings() {
		return wp_parse_args(
			(array) get_option( self::OPTION, array() ),
			array(
				'enabled'       => 0,
				'token'         => '',
				'title'         => '',
				'welcome'       => '',
				'suggestions'   => '',
				'label'         => '',
				'color'         => '#0d5c5a',
				'logo'          => '',
				'position'      => 'right',
				'show_on'       => 'all',
				'pages'         => array(),
				'hide_checkout' => 0,
			)
		);
	}

	/** Settings as data attributes for widget.js. Empty ones are left out. */
	private static function attributes( $settings ) {
		$suggestions = array_filter( array_map( 'trim', explode( "\n", $settings['suggestions'] ) ) );
		return array_filter(
			array(
				'data-api'         => VISIONARIES_AI_API,
				'data-token'       => $settings['token'],
				'data-title'       => $settings['title'],
				'data-welcome'     => $settings['welcome'],
				'data-color'       => $settings['color'],
				'data-logo'        => $settings['logo'],
				'data-suggestions' => implode( '|', $suggestions ),
			)
		);
	}

	/** Address of the chat script that ships with the plugin. */
	private static function script_url() {
		return plugins_url( 'assets/widget.js', VISIONARIES_AI_FILE ) . '?ver=' . VISIONARIES_AI_VERSION;
	}

	/** [visionaries_chat height="600"] shows the chat inside a page. */
	public static function shortcode( $atts ) {
		$settings = self::settings();
		$atts     = shortcode_atts( array( 'height' => 600 ), $atts, 'visionaries_chat' );
		if ( ! $settings['enabled'] || ! $settings['token'] ) {
			return current_user_can( 'manage_options' )
				? '<p>' . esc_html__( 'The Visionaries chat is switched off or not connected. Only you can see this note.', 'visionaries-ai-assistant' ) . '</p>'
				: '';
		}
		self::$inline = true;
		$height       = min( 1200, max( 320, absint( $atts['height'] ) ) );
		$html         = '<div data-visionaries-chat style="height:' . $height . 'px;max-width:100%;border:1px solid #d5dfde;border-radius:12px;overflow:hidden"';
		foreach ( self::attributes( $settings ) as $name => $value ) {
			$html .= ' ' . $name . '="' . esc_attr( $value ) . '"';
		}
		return $html . '></div>';
	}

	/** Prints the script once, with the floating button unless the page has its own chat. */
	public static function footer() {
		$settings = self::settings();
		if ( ! $settings['enabled'] || ! $settings['token'] ) {
			return;
		}
		$script = array(
			'src'   => self::script_url(),
			'async' => true,
		);
		if ( ! self::$inline ) {
			if ( ! self::visible_here( $settings ) ) {
				return;
			}
			$script += self::attributes( $settings ) + array(
				'data-position' => $settings['position'],
				'data-label'    => $settings['label'] ? $settings['label'] : __( 'Chat with us', 'visionaries-ai-assistant' ),
			);
		}
		wp_print_script_tag( $script );
	}

	/** Whether the floating button belongs on the current page. */
	private static function visible_here( $settings ) {
		if ( $settings['hide_checkout'] && function_exists( 'is_cart' ) && ( is_cart() || is_checkout() ) ) {
			return false;
		}
		if ( 'all' === $settings['show_on'] ) {
			return true;
		}
		$page = get_queried_object_id();
		if ( function_exists( 'is_shop' ) && is_shop() ) {
			$page = wc_get_page_id( 'shop' );
		}
		// A blog home page without a static page has no ID of its own.
		$listed = $page && ! is_tax() && ! is_category() && ! is_tag() && ! is_author()
			&& in_array( (int) $page, array_map( 'intval', $settings['pages'] ), true );
		return 'only' === $settings['show_on'] ? $listed : ! $listed;
	}

	/** Asks the server whether the connection key works for this website. */
	public static function connection( $token ) {
		$parts  = wp_parse_url( home_url() );
		$origin = $parts['scheme'] . '://' . $parts['host'] . ( isset( $parts['port'] ) ? ':' . $parts['port'] : '' );
		$answer = wp_remote_get(
			VISIONARIES_AI_API . '/chat/status?token=' . rawurlencode( $token ),
			array(
				'timeout' => 8,
				'headers' => array( 'Origin' => $origin ),
			)
		);
		if ( is_wp_error( $answer ) ) {
			return array( false, __( 'The Visionaries server cannot be reached. Visitors may still be able to chat. Try again in a few minutes.', 'visionaries-ai-assistant' ) );
		}
		$data = json_decode( wp_remote_retrieve_body( $answer ), true );
		switch ( wp_remote_retrieve_response_code( $answer ) ) {
			case 200:
				/* translators: %s: name of the connected assistant */
				return array( true, sprintf( __( 'Connected to %s.', 'visionaries-ai-assistant' ), isset( $data['name'] ) ? $data['name'] : '' ) );
			case 403:
				/* translators: %s: address of this website */
				return array( false, sprintf( __( 'This key is not allowed on this website. In Visionaries AI Studio, add %s to the website addresses of this chat.', 'visionaries-ai-assistant' ), $origin ) );
			case 404:
				return array( false, __( 'This connection key does not work. It may be mistyped, switched off or expired.', 'visionaries-ai-assistant' ) );
			default:
				return array( false, __( 'The Visionaries server gave an unexpected answer. Try again in a few minutes.', 'visionaries-ai-assistant' ) );
		}
	}
}
