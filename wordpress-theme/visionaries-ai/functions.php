<?php
/**
 * Visionaries AI theme setup and the optional chat widget.
 *
 * @package visionaries-ai
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action(
	'after_setup_theme',
	function () {
		add_theme_support( 'wp-block-styles' );
		add_theme_support( 'editor-styles' );
		add_editor_style( 'style.css' );
	}
);

add_action(
	'wp_enqueue_scripts',
	function () {
		wp_enqueue_style( 'visionaries-ai', get_stylesheet_uri(), array(), wp_get_theme()->get( 'Version' ) );
	}
);

add_action(
	'init',
	function () {
		register_block_pattern_category( 'visionaries', array( 'label' => __( 'Visionaries', 'visionaries-ai' ) ) );
	}
);

/**
 * Appearance > Customize > Visionaries chat.
 * The widget token comes from the AI Studio dashboard: Share > Add to a website.
 */
add_action(
	'customize_register',
	function ( $wp_customize ) {
		$wp_customize->add_section(
			'visionaries_chat',
			array(
				'title'       => __( 'Visionaries chat', 'visionaries-ai' ),
				'description' => __( 'Shows the AI Studio chat button on every page. In the AI Studio dashboard open Share, choose "Add to a website", add this site\'s address and copy the token from the snippet.', 'visionaries-ai' ),
				'priority'    => 160,
			)
		);
		$fields = array(
			'visionaries_chat_token'  => array( __( 'Widget token', 'visionaries-ai' ), '', 'sanitize_text_field' ),
			'visionaries_chat_api'    => array( __( 'Studio API address', 'visionaries-ai' ), 'https://paxbmkdxjzbodcopsdkp.supabase.co/functions/v1/studio', 'esc_url_raw' ),
			'visionaries_chat_script' => array( __( 'Widget script address', 'visionaries-ai' ), 'https://eatinbudget23-source.github.io/visionaries_tools/widget.js', 'esc_url_raw' ),
		);
		foreach ( $fields as $id => $field ) {
			$wp_customize->add_setting(
				$id,
				array(
					'default'           => $field[1],
					'sanitize_callback' => $field[2],
				)
			);
			$wp_customize->add_control(
				$id,
				array(
					'label'   => $field[0],
					'section' => 'visionaries_chat',
					'type'    => 'text',
				)
			);
		}
	}
);

add_action(
	'wp_footer',
	function () {
		$token  = get_theme_mod( 'visionaries_chat_token', '' );
		$api    = get_theme_mod( 'visionaries_chat_api', 'https://paxbmkdxjzbodcopsdkp.supabase.co/functions/v1/studio' );
		$script = get_theme_mod( 'visionaries_chat_script', 'https://eatinbudget23-source.github.io/visionaries_tools/widget.js' );
		if ( '' === $token || '' === $api || '' === $script ) {
			return;
		}
		printf(
			'<script src="%s" data-api="%s" data-token="%s" async></script>' . "\n",
			esc_url( $script ),
			esc_attr( $api ),
			esc_attr( $token )
		);
	}
);
