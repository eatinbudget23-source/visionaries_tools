<?php
/**
 * The settings page under Settings, Visionaries AI.
 *
 * @package VisionariesAiAssistant
 */

defined( 'ABSPATH' ) || exit;

/** Settings page, input checks and links. */
class Visionaries_Ai_Settings {

	const PAGE = 'visionaries-ai-assistant';

	/** Connects the hooks. */
	public static function init() {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ) );
		add_action( 'admin_init', array( __CLASS__, 'register' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'scripts' ) );
		add_filter( 'plugin_action_links_' . plugin_basename( VISIONARIES_AI_FILE ), array( __CLASS__, 'links' ) );
	}

	/** Adds the page. */
	public static function menu() {
		add_options_page( 'Visionaries AI Assistant', 'Visionaries AI', 'manage_options', self::PAGE, array( __CLASS__, 'page' ) );
	}

	/** Adds a Settings link to the plugin list. */
	public static function links( $links ) {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'options-general.php?page=' . self::PAGE ) ) . '">' . esc_html__( 'Settings', 'visionaries-ai-assistant' ) . '</a>' );
		return $links;
	}

	/** Registers the option and a suggested privacy text. */
	public static function register() {
		register_setting( self::PAGE, Visionaries_Ai_Chat::OPTION, array( 'sanitize_callback' => array( __CLASS__, 'clean' ) ) );
		if ( function_exists( 'wp_add_privacy_policy_content' ) ) {
			wp_add_privacy_policy_content(
				'Visionaries AI Assistant',
				'<p>' . esc_html__( 'Our website chat is run by Visionaries AI. When you use it, your messages are sent to Visionaries AI and to its AI provider to write an answer, and our team can read them. Nothing is sent before you open the chat.', 'visionaries-ai-assistant' ) . '</p>'
			);
		}
	}

	/** Loads WordPress's own colour picker and media library on this page only. */
	public static function scripts( $hook ) {
		if ( 'settings_page_' . self::PAGE !== $hook ) {
			return;
		}
		wp_enqueue_media();
		wp_enqueue_style( 'wp-color-picker' );
		wp_enqueue_script( 'visionaries-ai-admin', plugins_url( 'assets/admin.js', VISIONARIES_AI_FILE ), array( 'jquery', 'wp-color-picker' ), VISIONARIES_AI_VERSION, true );
	}

	/** Checks everything before it is saved. */
	public static function clean( $input ) {
		$input = is_array( $input ) ? $input : array();
		$text  = static function ( $key, $max ) use ( $input ) {
			return mb_substr( sanitize_text_field( isset( $input[ $key ] ) ? $input[ $key ] : '' ), 0, $max );
		};
		$token = trim( $text( 'token', 100 ) );
		if ( '' !== $token && ! preg_match( '/^[A-Za-z0-9_-]{20,100}$/', $token ) ) {
			add_settings_error( self::PAGE, 'token', __( 'That does not look like a connection key. Copy it again from Visionaries AI Studio.', 'visionaries-ai-assistant' ) );
			$token = Visionaries_Ai_Chat::settings()['token'];
		}
		$color = sanitize_hex_color( $text( 'color', 7 ) );
		$logo  = esc_url_raw( $text( 'logo', 500 ), array( 'https' ) );
		if ( '' !== $text( 'logo', 500 ) && '' === $logo ) {
			add_settings_error( self::PAGE, 'logo', __( 'The logo needs an address that starts with https://.', 'visionaries-ai-assistant' ) );
		}
		$suggestions = array_slice( array_filter( array_map( 'trim', explode( "\n", str_replace( '|', ' ', sanitize_textarea_field( isset( $input['suggestions'] ) ? $input['suggestions'] : '' ) ) ) ) ), 0, 6 );
		return array(
			'enabled'       => empty( $input['enabled'] ) ? 0 : 1,
			'token'         => $token,
			'title'         => $text( 'title', 80 ),
			'welcome'       => $text( 'welcome', 500 ),
			'suggestions'   => implode( "\n", $suggestions ),
			'label'         => $text( 'label', 40 ),
			'color'         => $color && 7 === strlen( $color ) ? $color : '#0d5c5a',
			'logo'          => $logo,
			'position'      => 'left' === $text( 'position', 5 ) ? 'left' : 'right',
			'show_on'       => in_array( $text( 'show_on', 6 ), array( 'all', 'only', 'except' ), true ) ? $text( 'show_on', 6 ) : 'all',
			'pages'         => array_values( array_filter( array_map( 'absint', isset( $input['pages'] ) ? (array) $input['pages'] : array() ) ) ),
			'hide_checkout' => empty( $input['hide_checkout'] ) ? 0 : 1,
		);
	}

	/** One table row with a label. */
	private static function row( $id, $label, $field, $help = '' ) {
		echo '<tr><th scope="row"><label for="vai-' . esc_attr( $id ) . '">' . esc_html( $label ) . '</label></th><td>';
		echo $field; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Escaped where it is built.
		if ( $help ) {
			echo '<p class="description">' . esc_html( $help ) . '</p>';
		}
		echo '</td></tr>';
	}

	/** A text input. */
	private static function input( $id, $value, $extra = '' ) {
		return '<input type="text" class="regular-text" id="vai-' . esc_attr( $id ) . '" name="' . esc_attr( Visionaries_Ai_Chat::OPTION . '[' . $id . ']' ) . '" value="' . esc_attr( $value ) . '" ' . $extra . '>';
	}

	/** A drop-down list. */
	private static function select( $id, $value, $options ) {
		$html = '<select id="vai-' . esc_attr( $id ) . '" name="' . esc_attr( Visionaries_Ai_Chat::OPTION . '[' . $id . ']' ) . '">';
		foreach ( $options as $key => $label ) {
			$html .= '<option value="' . esc_attr( $key ) . '"' . selected( $value, $key, false ) . '>' . esc_html( $label ) . '</option>';
		}
		return $html . '</select>';
	}

	/** A checkbox. */
	private static function checkbox( $id, $value, $label ) {
		return '<label><input type="checkbox" id="vai-' . esc_attr( $id ) . '" name="' . esc_attr( Visionaries_Ai_Chat::OPTION . '[' . $id . ']' ) . '" value="1"' . checked( $value, 1, false ) . '> ' . esc_html( $label ) . '</label>';
	}

	/** Prints the page. */
	public static function page() {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		$s    = Visionaries_Ai_Chat::settings();
		$name = Visionaries_Ai_Chat::OPTION;
		echo '<div class="wrap"><h1>Visionaries AI Assistant</h1>';
		if ( $s['token'] ) {
			list( $ok, $message ) = Visionaries_Ai_Chat::connection( $s['token'] );
			echo '<div class="notice inline ' . ( $ok ? 'notice-success' : 'notice-error' ) . '" id="vai-status"><p>' . esc_html( $message );
			if ( $ok && ! $s['enabled'] ) {
				echo ' ' . esc_html__( 'The chat is still switched off below.', 'visionaries-ai-assistant' );
			}
			echo '</p></div>';
		} else {
			echo '<div class="notice inline notice-info" id="vai-status"><p>' . esc_html__( 'Paste your connection key to start. You find it in Visionaries AI Studio under Demo and website chat.', 'visionaries-ai-assistant' ) . '</p></div>';
		}
		echo '<form method="post" action="options.php">';
		settings_fields( self::PAGE );

		echo '<h2>' . esc_html__( 'Connection', 'visionaries-ai-assistant' ) . '</h2><table class="form-table" role="presentation">';
		self::row( 'enabled', __( 'Chat', 'visionaries-ai-assistant' ), self::checkbox( 'enabled', $s['enabled'], __( 'Show the chat on this website', 'visionaries-ai-assistant' ) ) );
		self::row( 'token', __( 'Connection key', 'visionaries-ai-assistant' ), self::input( 'token', $s['token'], 'autocomplete="off" spellcheck="false"' ), __( 'The key works only on the website addresses set in Visionaries AI Studio.', 'visionaries-ai-assistant' ) );

		echo '</table><h2>' . esc_html__( 'Look', 'visionaries-ai-assistant' ) . '</h2><table class="form-table" role="presentation">';
		self::row( 'title', __( 'Chat title', 'visionaries-ai-assistant' ), self::input( 'title', $s['title'], 'maxlength="80"' ), __( 'Leave empty to use the name of your assistant.', 'visionaries-ai-assistant' ) );
		self::row( 'welcome', __( 'Welcome message', 'visionaries-ai-assistant' ), self::input( 'welcome', $s['welcome'], 'maxlength="500" dir="auto"' ), __( 'Leave empty to use the greeting from Visionaries AI Studio.', 'visionaries-ai-assistant' ) );
		self::row( 'suggestions', __( 'Suggested questions', 'visionaries-ai-assistant' ), '<textarea id="vai-suggestions" class="large-text" rows="4" dir="auto" name="' . esc_attr( $name ) . '[suggestions]">' . esc_textarea( $s['suggestions'] ) . '</textarea>', __( 'One question per line, up to six.', 'visionaries-ai-assistant' ) );
		self::row( 'label', __( 'Button text', 'visionaries-ai-assistant' ), self::input( 'label', $s['label'], 'maxlength="40" dir="auto" placeholder="' . esc_attr__( 'Chat with us', 'visionaries-ai-assistant' ) . '"' ) );
		self::row( 'color', __( 'Colour', 'visionaries-ai-assistant' ), self::input( 'color', $s['color'], 'data-default-color="#0d5c5a"' ) );
		self::row( 'logo', __( 'Logo', 'visionaries-ai-assistant' ), self::input( 'logo', $s['logo'], 'placeholder="https://"' ) . ' <button type="button" class="button" id="vai-logo-choose">' . esc_html__( 'Choose image', 'visionaries-ai-assistant' ) . '</button>' );
		self::row(
			'position',
			__( 'Position', 'visionaries-ai-assistant' ),
			self::select(
				'position',
				$s['position'],
				array(
					'right' => __( 'Bottom right', 'visionaries-ai-assistant' ),
					'left'  => __( 'Bottom left', 'visionaries-ai-assistant' ),
				)
			)
		);

		echo '</table><h2>' . esc_html__( 'Where it shows', 'visionaries-ai-assistant' ) . '</h2><table class="form-table" role="presentation">';
		self::row(
			'show_on',
			__( 'Pages', 'visionaries-ai-assistant' ),
			self::select(
				'show_on',
				$s['show_on'],
				array(
					'all'    => __( 'Every page', 'visionaries-ai-assistant' ),
					'only'   => __( 'Only the pages chosen below', 'visionaries-ai-assistant' ),
					'except' => __( 'Every page except those chosen below', 'visionaries-ai-assistant' ),
				)
			)
		);
		$list = '<div style="max-height:180px;overflow:auto;border:1px solid #c3c4c7;padding:8px 12px;max-width:420px;background:#fff">';
		foreach ( get_pages( array( 'number' => 500 ) ) as $page ) {
			$list .= '<label style="display:block"><input type="checkbox" name="' . esc_attr( $name ) . '[pages][]" value="' . esc_attr( $page->ID ) . '"' . checked( in_array( (int) $page->ID, array_map( 'intval', $s['pages'] ), true ), true, false ) . '> ' . esc_html( $page->post_title ? $page->post_title : '#' . $page->ID ) . '</label>';
		}
		self::row( 'pages', __( 'Chosen pages', 'visionaries-ai-assistant' ), $list . '</div>' );
		if ( class_exists( 'WooCommerce' ) ) {
			self::row( 'hide_checkout', 'WooCommerce', self::checkbox( 'hide_checkout', $s['hide_checkout'], __( 'Hide the chat button on the cart and checkout pages', 'visionaries-ai-assistant' ) ) );
		} elseif ( $s['hide_checkout'] ) {
			echo '<input type="hidden" name="' . esc_attr( $name ) . '[hide_checkout]" value="1">';
		}
		echo '</table><p>' . esc_html__( 'To put the chat inside a page, use the shortcode [visionaries_chat] or the Visionaries AI Chat widget in Elementor. The floating button is hidden on that page.', 'visionaries-ai-assistant' ) . '</p>';
		submit_button();
		echo '</form></div>';
	}
}
